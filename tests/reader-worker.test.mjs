import test from 'node:test';
import assert from 'node:assert/strict';
import {
    decodeBookText,
    parseBookBuffer,
    searchBookChapters,
} from '../lib/reader-text-engine.mjs';
import {createReaderWorkerClient} from '../lib/reader-worker-client.mjs';

test('reader-text-engine 正确解码多编码、切分章节及无章纯文本分块与检索', () => {
    // 1. UTF-8 与 UTF-16LE BOM 解码
    const utf8 = new TextEncoder().encode('第一章 开端\n第一段正文\n第二章 发展\n关键词在这里出现');
    assert.ok(decodeBookText(utf8.buffer).includes('第一章 开端'));

    const utf16le = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]);
    assert.equal(decodeBookText(utf16le.buffer), 'AB');

    // 2. 章节切分与空白文件处理
    const emptyRes = parseBookBuffer('empty.txt', new Uint8Array([0x20, 0x0a]).buffer);
    assert.equal(emptyRes.empty, true);
    assert.equal(emptyRes.book, null);

    const parsed = parseBookBuffer('demo.txt', utf8.buffer, {id: 'b_demo'});
    assert.equal(parsed.empty, false);
    assert.equal(parsed.book.id, 'b_demo');
    assert.equal(parsed.book.chapters.length, 2);
    assert.equal(parsed.book.chapters[0].title, '第一章 开端');

    // 3. 无章节长文按每 40 段自动分块
    const lines = Array.from({length: 95}, (_, i) => `这是第 ${i + 1} 段`);
    const chunked = parseBookBuffer('prose.txt', new TextEncoder().encode(lines.join('\n')).buffer);
    assert.equal(chunked.book.chapters.length, 3);
    assert.equal(chunked.book.chapters[0].content.length, 40);
    assert.equal(chunked.book.chapters[2].content.length, 15);

    // 4. 全文检索支持大小写不敏感与 maxMatches 截断
    const search = searchBookChapters(parsed.book.chapters, '关键词');
    assert.equal(search.matches.length, 1);
    assert.equal(search.matchedChapterCount, 1);
    assert.equal(search.matches[0].chapterIndex, 1);
    assert.equal(search.truncated, false);

    const manyChapters = Array.from({length: 5}, (_, idx) => ({
        title: `Ch ${idx}`,
        content: ['hit hit hit'],
    }));
    const capped = searchBookChapters(manyChapters, 'HIT', {maxMatches: 4});
    assert.equal(capped.matches.length, 4);
    assert.equal(capped.truncated, true);
});

test('createReaderWorkerClient：小任务主线程快速返回、大任务零拷贝投递 Worker、异常自动降级主线程', async () => {
    let workerCreated = 0;
    let workerTerminated = 0;
    let lastPosted = null;
    let failMode = false;

    class MockWorker {
        constructor(url, opts) {
            workerCreated += 1;
            this.url = url;
            this.opts = opts;
        }
        postMessage(msg, transfer) {
            lastPosted = {msg, transfer};
            queueMicrotask(() => {
                if (failMode) {
                    this.onerror?.(new Error('Simulated worker crash'));
                    return;
                }
                if (msg.type === 'parse-buffer') {
                    const res = parseBookBuffer(msg.fileName, msg.buffer, {id: msg.bookId});
                    this.onmessage?.({data: {id: msg.id, ok: true, result: res}});
                } else if (msg.type === 'search-chapters') {
                    const res = searchBookChapters(msg.chapters, msg.query, {maxMatches: msg.maxMatches});
                    this.onmessage?.({data: {id: msg.id, ok: true, result: res}});
                }
            });
        }
        terminate() {
            workerTerminated += 1;
        }
    }

    const client = createReaderWorkerClient({
        WorkerCtor: MockWorker,
        parseWorkerThresholdBytes: 100,
        searchWorkerThresholdChars: 100,
    });

    // 小文件走主线程快速路径，不启动 Worker
    const smallBuf = new TextEncoder().encode('第一章 短篇\n你好').buffer;
    const smallRes = await client.parseBuffer('small.txt', smallBuf);
    assert.equal(smallRes.book.chapters[0].title, '第一章 短篇');
    assert.equal(workerCreated, 0);

    // 大文件走 Worker + Transferable 零拷贝
    const bigText = '第一章 长篇\n' + '这是一段很长很长的测试文本。'.repeat(20);
    const bigBuf = new TextEncoder().encode(bigText).buffer;
    const bigRes = await client.parseBuffer('big.txt', bigBuf);
    assert.equal(workerCreated, 1);
    assert.equal(lastPosted.transfer.length, 1);
    assert.equal(bigBuf.byteLength > 100, true, '原 buffer 应保留以防 Worker 失败需降级');
    assert.equal(bigRes.book.title, 'big');

    // 大书搜索走 Worker
    const chapters = Array.from({length: 12}, (_, i) => ({
        title: `第 ${i + 1} 章`,
        content: [`第 ${i + 1} 章正文包含目标词`],
    }));
    const searchRes = await client.searchChapters(chapters, '目标词');
    assert.equal(searchRes.matches.length, 12);
    assert.equal(searchRes.matchedChapterCount, 12);

    // Worker 运行期崩溃时透明降级回主线程，不丢失数据也不报错
    failMode = true;
    const fallbackParsed = await client.parseBuffer('big.txt', bigBuf);
    assert.equal(fallbackParsed.empty, false);
    assert.ok(workerTerminated >= 1);

    const fallbackSearch = await client.searchChapters(chapters, '目标词');
    assert.equal(fallbackSearch.matches.length, 12);

    client.dispose();
});

test('回收空闲解析线程不打断正在进行的导入，下次任务可重新创建线程', async () => {
    const workers = [];
    class ControlledWorker {
        constructor() { workers.push(this); }
        postMessage({id}) { this.finish = () => this.onmessage({data: {id, ok: true, result: '已解析'}}); }
        terminate() { this.closed = true; }
    }
    const client = createReaderWorkerClient({WorkerCtor: ControlledWorker, parseWorkerThresholdBytes: 1});
    try {
        for (let i = 0; i < 2; i++) {
            const done = client.parseBuffer('书.txt', new ArrayBuffer(10));
            client.releaseIdleWorker();
            assert.equal(workers.length, i + 1);
            assert.equal(workers[i].closed, undefined);
            workers[i].finish();
            assert.equal(await done, '已解析');
            client.releaseIdleWorker();
            assert.equal(workers[i].closed, true);
        }
    } finally { client.dispose(); }
});

test('后台无响应时，触发超时的导入和并发搜索都能回退，并可重建 Worker', {timeout: 3000}, async () => {
    const workers = [];
    class StalledWorker {
        constructor() { workers.push(this); }
        postMessage() {}
        terminate() { this.closed = true; }
    }
    const client = createReaderWorkerClient({WorkerCtor: StalledWorker, timeoutMs: 20, parseWorkerThresholdBytes: 1});
    const text = new TextEncoder().encode('第一章 开场\n没有丢失的数据').buffer;
    const chapters = [{title: '开场', content: ['没有丢失的数据']}];
    const [parsed, results] = await Promise.all([
        client.parseBuffer('保留原文.txt', text),
        client.searchChapters(chapters, '数据', {forceWorker: true}),
    ]);
    assert.equal(parsed.book.title, '保留原文');
    assert.equal(results.matches.length, 1);
    assert.equal(workers[0].closed, true);
    const latest = client.searchChapters(chapters, '数据', {forceWorker: true});
    workers[0].onerror(new Error('stale'));
    assert.equal(workers[1].closed, undefined);
    workers[1].onmessageerror(new Error('decode failure'));
    assert.equal((await latest).matches.length, 1);
    const cancelled = client.parseBuffer('已退出.txt', text);
    client.dispose();
    await assert.rejects(cancelled, /disposed/);
});
