import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
    CHAPTER_STORE,
    LEGACY_BOOK_STORE,
    META_STORE,
    PDF_STORE,
    createReaderBookDb,
    extractBookMeta,
    hydrateStubBook,
} from '../lib/reader-book-db.mjs';

function createMockBookIdb({initialVersion = 0, seedLegacyBooks = []} = {}) {
    let dbVersion = initialVersion;
    const stores = new Map();
    if (seedLegacyBooks.length) {
        const map = new Map();
        for (const b of seedLegacyBooks) map.set(b.id, {...b});
        stores.set(LEGACY_BOOK_STORE, {keyPath: 'id', data: map, indexes: new Map()});
    }
    const stats = {
        legacyGetAll: 0,
        metaGetAll: 0,
        chapterGet: 0,
        chapterGetAll: 0,
        pdfGet: 0,
    };

    function makeCursorApi(entries, map, onDelete) {
        const req = {};
        let idx = 0;
        const emit = () => {
            if (idx >= entries.length) {
                req.result = null;
                req.onsuccess?.();
                return;
            }
            const [key, val] = entries[idx++];
            req.result = {
                key,
                value: val,
                delete() { onDelete(key); },
                continue() { queueMicrotask(emit); },
            };
            req.onsuccess?.();
        };
        queueMicrotask(emit);
        return req;
    }

    function makeStoreApi(name) {
        const storeDef = stores.get(name);
        const map = storeDef.data;
        const keyPath = storeDef.keyPath;
        return {
            createIndex(idxName, idxKeyPath) {
                storeDef.indexes.set(idxName, idxKeyPath);
            },
            index(idxName) {
                const idxKeyPath = storeDef.indexes.get(idxName);
                return {
                    getAll(filterValue) {
                        if (name === CHAPTER_STORE) stats.chapterGetAll += 1;
                        const req = {};
                        const matched = [...map.values()].filter(v => v?.[idxKeyPath] === filterValue);
                        queueMicrotask(() => { req.result = matched; req.onsuccess?.(); });
                        return req;
                    },
                    openCursor(filterValue) {
                        const entries = [...map.entries()].filter(([, v]) => v?.[idxKeyPath] === filterValue);
                        return makeCursorApi(entries, map, k => map.delete(k));
                    },
                };
            },
            get(key) {
                if (name === CHAPTER_STORE) stats.chapterGet += 1;
                if (name === PDF_STORE) stats.pdfGet += 1;
                const req = {};
                queueMicrotask(() => { req.result = map.get(key); req.onsuccess?.(); });
                return req;
            },
            put(obj) {
                const req = {};
                const k = obj[keyPath];
                map.set(k, obj);
                queueMicrotask(() => { req.result = k; req.onsuccess?.(); });
                return req;
            },
            delete(key) {
                const req = {};
                map.delete(key);
                queueMicrotask(() => req.onsuccess?.());
                return req;
            },
            getAll() {
                if (name === LEGACY_BOOK_STORE) stats.legacyGetAll += 1;
                if (name === META_STORE) stats.metaGetAll += 1;
                const req = {};
                const rows = [...map.values()];
                queueMicrotask(() => { req.result = rows; req.onsuccess?.(); });
                return req;
            },
            openCursor() {
                return makeCursorApi([...map.entries()], map, k => map.delete(k));
            },
        };
    }

    const dbApi = {
        objectStoreNames: {contains: name => stores.has(name)},
        createObjectStore(name, {keyPath = 'id'} = {}) {
            if (!stores.has(name)) stores.set(name, {keyPath, data: new Map(), indexes: new Map()});
            return makeStoreApi(name);
        },
        transaction(storeNames) {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const tx = {
                objectStore: name => {
                    if (!names.includes(name)) throw new Error(`Store ${name} not in tx`);
                    return makeStoreApi(name);
                },
            };
            setTimeout(() => tx.oncomplete?.(), 0);
            return tx;
        },
    };

    return {
        stores,
        stats,
        indexedDB: {
            open(_name, version) {
                const req = {result: dbApi};
                queueMicrotask(() => {
                    if (version > dbVersion) {
                        dbVersion = version;
                        req.transaction = {objectStore: name => makeStoreApi(name)};
                        req.onupgradeneeded?.();
                    }
                    setTimeout(() => req.onsuccess?.(), 0);
                });
                return req;
            },
        },
    };
}

test('书籍元数据与正文/PDF 彻底分离：listBookMeta 零正文读取，按需读取单章与单本 PDF', async () => {
    const idb = createMockBookIdb();
    const db = createReaderBookDb({dbName: 'lanmao_reader_db_u1', indexedDB: idb.indexedDB});

    const txtBook = {
        id: 'txt_1',
        title: '长篇小说',
        author: '作者甲',
        format: 'txt',
        chapters: [
            {title: '第一章', content: ['第一段', '第二段']},
            {title: '第二章', content: ['第三段']},
            {title: '第三章', content: ['第四段']},
        ],
    };
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]).buffer;
    const pdfBook = {
        id: 'pdf_1',
        title: '论文 PDF',
        author: '作者乙',
        format: 'pdf',
        chapters: [{title: '第 1 页', page: 1}],
        pdfData: pdfBytes,
    };

    assert.equal(await db.saveBook(txtBook), true);
    assert.equal(await db.saveBook(pdfBook), true);

    const metas = await db.listBookMeta();
    assert.equal(metas.length, 2);
    assert.equal(idb.stats.chapterGet, 0, '列书架不能读取任何章节正文');
    assert.equal(idb.stats.pdfGet, 0, '列书架不能读取任何 PDF 二进制');

    const txtMeta = metas.find(m => m.id === 'txt_1');
    assert.equal(Object.hasOwn(txtMeta, 'chapters'), false);
    assert.equal(txtMeta.chapterCount, 3);
    const stub = hydrateStubBook(txtMeta);
    assert.equal(stub._lazyBody, true);
    assert.equal(stub.chapters[0]._lazy, true);
    assert.equal(stub.chapters[0].content, undefined);

    const pdfMeta = metas.find(m => m.id === 'pdf_1');
    assert.equal(Object.hasOwn(pdfMeta, 'pdfData'), false);
    const pdfStub = hydrateStubBook(pdfMeta);
    assert.equal(pdfStub._lazyPdf, true);

    // 按需读取单章
    const ch2 = await db.loadChapter('txt_1', 1);
    assert.deepEqual(ch2.content, ['第三段']);
    assert.equal(idb.stats.chapterGet, 1);

    const batch = await db.loadChapterBatch('txt_1', [2, 0, 1, 50]);
    assert.deepEqual(batch.map(row => row?.index), [2, 0, 1, undefined]);
    assert.equal(idb.stats.chapterGet, 5);
    assert.deepEqual(await db.loadChapterBatch('txt_1', []), []);
    await assert.rejects(db.loadChapterBatch('txt_1', [-1]));
    assert.equal(stub.chapters[1].content, undefined);

    // 按需读取单本 PDF
    const loadedPdf = await db.loadPdfData('pdf_1');
    assert.equal(loadedPdf.byteLength, 8);
    assert.equal(idb.stats.pdfGet, 1);

    // 覆盖章节数变少的书时，清除尾部冗余章节
    await db.saveBook({...txtBook, chapters: [{title: '精简版', content: ['仅一章']}]});
    const allChapters = await db.loadAllChapters('txt_1');
    assert.equal(allChapters.length, 1);
    assert.equal(allChapters[0].title, '精简版');

    // 完整导出并校验 deleteBook 彻底删除三表
    const exported = await db.exportAllBooks();
    const expPdf = exported.find(b => b.id === 'pdf_1');
    assert.equal(expPdf.pdfData.byteLength, 8);
    assert.equal(await db.deleteBook('txt_1'), true);
    assert.equal(idb.stores.get(META_STORE).data.has('txt_1'), false);
    assert.equal((await db.loadAllChapters('txt_1')).length, 0);
});

test('v1 custom_books 使用游标逐本无损迁移至 v2 拆分存储，绝不调用 custom_books.getAll()', async () => {
    const legacyPdf = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    const idb = createMockBookIdb({
        initialVersion: 1,
        seedLegacyBooks: [
            {id: 'old_txt', title: '旧 TXT', chapters: [{title: 'Ch1', content: ['hello']}]},
            {id: 'old_pdf', title: '旧 PDF', format: 'pdf', chapters: [{title: 'P1', page: 1}], pdfData: legacyPdf},
        ],
    });
    const db = createReaderBookDb({dbName: 'lanmao_reader_db_u1', indexedDB: idb.indexedDB});

    const metas = await db.listBookMeta();
    assert.equal(idb.stats.legacyGetAll, 0, '迁移过程禁止调用 custom_books.getAll()');
    assert.equal(metas.length, 2);
    assert.equal(idb.stores.get(LEGACY_BOOK_STORE).data.size, 0, '迁移落盘校验后应清理旧记录');
    assert.deepEqual((await db.loadChapter('old_txt', 0)).content, ['hello']);
    assert.equal((await db.loadPdfData('old_pdf')).byteLength, 5);
});

test('extractBookMeta 不泄露正文或临时属性；reader.js 启动路径已彻底移除 custom_books 全量读取', () => {
    const meta = extractBookMeta({
        id: 'b1',
        title: '测试书',
        format: 'pdf',
        pdfData: new Uint8Array([1]).buffer,
        _blobUrl: 'blob:123',
        chapters: [{title: '第一页', page: 1, content: ['x']}],
    });
    assert.equal(Object.hasOwn(meta, 'pdfData'), false);
    assert.equal(Object.hasOwn(meta, '_blobUrl'), false);
    assert.equal(Object.hasOwn(meta, 'chapters'), false);
    assert.equal(meta.hasPdf, true);

    const readerJs = readFileSync(new URL('../reader.js', import.meta.url), 'utf8');
    const initSlice = readerJs.slice(readerJs.indexOf('function initCustomBooksStorage('), readerJs.indexOf('function saveCustomBook('));
    assert.equal(initSlice.includes('getAll('), false, 'initCustomBooksStorage 禁止对 custom_books 调用 getAll()');
    assert.ok(initSlice.includes('listBookMeta()'), 'initCustomBooksStorage 必须只读取轻量书架元数据');
});

test('旧副本不得覆盖同 ID 新书，切换格式会清理旧正文和 PDF', async () => {
    const idb = createMockBookIdb();
    const db = createReaderBookDb({dbName: 'replace', indexedDB: idb.indexedDB});
    const txt = {id: 'a', title: '新版', chapters: [{title: '起点', content: '保留字符串正文'}]};
    assert.equal(await db.saveBook(txt), true);
    assert.equal(await db.saveBook({...txt, title: '过期镜像'}, {ifMissing: true}), false);
    const [saved] = await db.exportAllBooks();
    assert.equal(saved.title, '新版');
    assert.equal(saved.chapters[0].content, '保留字符串正文');
    const pdf = {id: 'a', title: 'PDF', format: 'pdf', pdfData: new ArrayBuffer(10), chapters: []};
    assert.equal(await db.saveBook(pdf), true);
    assert.equal((await db.loadAllChapters('a')).length, 0);
    assert.equal(await db.saveBook({...pdf, pdfData: null}), false);
    assert.equal((await db.loadPdfData('a')).byteLength, 10);
    assert.equal(await db.saveBook(txt), true);
    assert.equal(await db.loadPdfData('a'), null);
});

test('拒绝占位内容覆盖和缺章备份，章节恢复后可直接重试', async () => {
    const idb = createMockBookIdb();
    const db = createReaderBookDb({dbName: 'no-empty-backup', indexedDB: idb.indexedDB});
    const chapters = [{title: '序言', content: ['开头']}, {title: '后记', content: ['完结']}];
    await db.saveBook({id: 'b', title: '两章', chapters});
    const [meta] = await db.listBookMeta();
    assert.equal(await db.saveBook(hydrateStubBook(meta)), false);
    const map = idb.stores.get(CHAPTER_STORE).data;
    const row = map.get('b::0');
    map.delete('b::0');
    await assert.rejects(db.exportAllBooks(), /章节正文缺失/);
    map.set('b::0', row);
    assert.deepEqual((await db.exportAllBooks())[0].chapters, chapters);
});

test('旧库正文不全时保留原始行，不能把迁移失败伪装成空书架备份', async () => {
    const raw = {id: 'old', title: '缺失正文', chapters: [{title: '标题'}]};
    const idb = createMockBookIdb({initialVersion: 1, seedLegacyBooks: [raw]});
    const db = createReaderBookDb({dbName: 'partial', indexedDB: idb.indexedDB});
    await db.listBookMeta();
    assert.equal(db.migrationIncomplete, true);
    assert.deepEqual(idb.stores.get(LEGACY_BOOK_STORE).data.get('old'), raw);
    await assert.rejects(db.exportAllBooks(), /尚未完整/);
});
