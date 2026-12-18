// 阅读器 Web Worker 客户端封装：大文本/全书搜索走后台线程，小任务与异常自动透明降级主线程
import {parseBookBuffer, searchBookChapters} from './reader-text-engine.mjs';

const DEFAULT_WORKER_URL = '/lib/workers/reader-worker.mjs';
const DEFAULT_PARSE_THRESHOLD_BYTES = 32 * 1024;
const DEFAULT_SEARCH_THRESHOLD_CHARS = 20000;
const DEFAULT_TIMEOUT_MS = 15000;

function estimateChaptersChars(chapters) {
    if (!Array.isArray(chapters)) return 0;
    let chars = 0;
    for (const ch of chapters) {
        if (!ch) continue;
        if (Array.isArray(ch.content)) {
            for (const p of ch.content) {
                if (typeof p === 'string') chars += p.length;
            }
        } else if (typeof ch.content === 'string') {
            chars += ch.content.length;
        }
    }
    return chars;
}

function slimChapters(chapters) {
    if (!Array.isArray(chapters)) return [];
    return chapters.map(ch => ({
        title: ch?.title || '',
        content: Array.isArray(ch?.content) ? ch.content : (typeof ch?.content === 'string' ? ch.content : []),
    }));
}

export function createReaderWorkerClient({
    WorkerCtor = globalThis.Worker,
    workerUrl = DEFAULT_WORKER_URL,
    parseWorkerThresholdBytes = DEFAULT_PARSE_THRESHOLD_BYTES,
    searchWorkerThresholdChars = DEFAULT_SEARCH_THRESHOLD_CHARS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    idleMs = 60000,
} = {}) {
    let worker = null;
    let idleTimer = null;
    let nextId = 1;
    let disposed = false;
    const pending = new Map();

    function destroyWorker(reason) {
        clearTimeout(idleTimer);
        idleTimer = null;
        if (worker) {
            try { worker.terminate?.(); } catch {}
            worker = null;
        }
        for (const [id, entry] of pending) {
            pending.delete(id);
            clearTimeout(entry.timer);
            entry.reject(reason || new Error('Worker terminated'));
        }
    }

    function releaseIdleWorker() {
        if (!worker || pending.size) return;
        destroyWorker();
    }

    function ensureWorker() {
        if (disposed || typeof WorkerCtor !== 'function') return null;
        if (worker) return worker;
        try {
            const instance = new WorkerCtor(workerUrl, {type: 'module'});
            instance.onmessage = event => {
                if (instance !== worker) return;
                const {id, ok, result, error} = event?.data || {};
                const entry = pending.get(id);
                if (!entry) return;
                pending.delete(id);
                clearTimeout(entry.timer);
                if (!pending.size) idleTimer = setTimeout(releaseIdleWorker, idleMs);
                if (ok) entry.resolve(result);
                else entry.reject(new Error(error || 'Worker error'));
            };
            instance.onerror = instance.onmessageerror = err => {
                if (instance !== worker) return;
                destroyWorker(err instanceof Error ? err : new Error(err?.message || 'Worker runtime error'));
            };
            worker = instance;
            return worker;
        } catch {
            return null;
        }
    }

    function runInWorker(message, transfer = []) {
        return new Promise((resolve, reject) => {
            clearTimeout(idleTimer);
            const instance = ensureWorker();
            if (!instance) {
                reject(new Error('Worker unavailable'));
                return;
            }
            const id = nextId++;
            const timer = setTimeout(() => {
                if (!pending.has(id)) return;
                // destroyWorker 负责拒绝所有请求，包括这个超时任务；提前删除会让它永远等不到结果。
                destroyWorker(new Error(`Worker timeout after ${timeoutMs}ms`));
            }, timeoutMs);

            pending.set(id, {resolve, reject, timer});
            try {
                instance.postMessage({...message, id}, transfer);
            } catch (err) {
                pending.delete(id);
                clearTimeout(timer);
                destroyWorker(err);
            }
        });
    }

    return {
        releaseIdleWorker,
        async parseBuffer(fileName, buffer, {bookId, forceWorker = false} = {}) {
            if (!buffer) return {empty: true, book: null};
            const useWorker = (forceWorker || buffer.byteLength >= parseWorkerThresholdBytes)
                && !disposed
                && typeof WorkerCtor === 'function';
            if (!useWorker) {
                return parseBookBuffer(fileName, buffer, {id: bookId});
            }
            try {
                // 复制一份通过 Transferable 零拷贝移交 Worker，原 buffer 保留用于异常透明降级。
                const copy = buffer.slice(0);
                return await runInWorker({type: 'parse-buffer', fileName, buffer: copy, bookId}, [copy]);
            } catch (error) {
                if (disposed) throw error;
                return parseBookBuffer(fileName, buffer, {id: bookId});
            }
        },
        async searchChapters(chapters, query, {maxMatches = 500, forceWorker = false} = {}) {
            const trimmed = String(query || '').trim();
            if (!trimmed || !Array.isArray(chapters) || !chapters.length) {
                return {matches: [], matchedChapterCount: 0, truncated: false};
            }
            const useWorker = (forceWorker || chapters.length >= 10 || estimateChaptersChars(chapters) >= searchWorkerThresholdChars)
                && !disposed
                && typeof WorkerCtor === 'function';
            if (!useWorker) {
                return searchBookChapters(chapters, trimmed, {maxMatches});
            }
            try {
                const payloadChapters = slimChapters(chapters);
                return await runInWorker({
                    type: 'search-chapters',
                    chapters: payloadChapters,
                    query: trimmed,
                    maxMatches,
                });
            } catch (error) {
                if (disposed) throw error;
                return searchBookChapters(chapters, trimmed, {maxMatches});
            }
        },
        dispose() {
            disposed = true;
            destroyWorker(new Error('Worker disposed'));
        },
    };
}
