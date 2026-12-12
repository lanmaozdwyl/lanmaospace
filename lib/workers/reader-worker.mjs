// 阅读器大文本解析与全文检索 Web Worker（ES Module）
import {parseBookBuffer, searchBookChapters} from '../reader-text-engine.mjs';

self.onmessage = event => {
    const payload = event?.data || {};
    const {id, type} = payload;
    try {
        if (type === 'parse-buffer') {
            const result = parseBookBuffer(payload.fileName, payload.buffer, {id: payload.bookId});
            self.postMessage({id, ok: true, result});
            return;
        }
        if (type === 'search-chapters') {
            const result = searchBookChapters(payload.chapters, payload.query, {maxMatches: payload.maxMatches});
            self.postMessage({id, ok: true, result});
            return;
        }
        throw new Error(`Unsupported worker task: ${type}`);
    } catch (error) {
        self.postMessage({
            id,
            ok: false,
            error: error?.message || 'Worker task failed',
        });
    }
};
