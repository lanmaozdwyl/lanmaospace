// 本地书籍元数据与正文/PDF 分离存储模块（IndexedDB v2）
// - books_meta: 仅存书架轻量信息与章节目录，启动零正文、零 PDF 二进制
// - book_chapters: 按章节分条存储正文，翻阅时按需读取当前章并后台预取下一章
// - pdf_files: 单独存放 PDF ArrayBuffer，退出阅读即释放内存
// - custom_books: 兼容旧版 v1 数据，启动后后台按游标逐本无损迁移并清理

export const READER_DB_VERSION = 2;
export const META_STORE = 'books_meta';
export const CHAPTER_STORE = 'book_chapters';
export const PDF_STORE = 'pdf_files';
export const LEGACY_BOOK_STORE = 'custom_books';

export function extractBookMeta(book) {
    if (!book || typeof book.id !== 'string' || !book.id) return null;
    const rawChapters = Array.isArray(book.chapters) ? book.chapters : [];
    const chaptersMeta = rawChapters.map((ch, idx) => {
        const entry = {title: typeof ch?.title === 'string' && ch.title ? ch.title : `第 ${idx + 1} 章`};
        if (ch?.page !== undefined) entry.page = ch.page;
        return entry;
    });
    const meta = {};
    for (const [k, v] of Object.entries(book)) {
        if (k === 'chapters' || k === 'pdfData' || k === 'pdfDataBase64' || k.startsWith('_')) continue;
        meta[k] = v;
    }
    meta.chaptersMeta = chaptersMeta;
    meta.chapterCount = chaptersMeta.length;
    meta.hasPdf = Boolean(book.format === 'pdf' && (book.pdfData?.byteLength || book.hasPdf || book._lazyPdf));
    return meta;
}

export function hydrateStubBook(meta) {
    if (!meta || typeof meta.id !== 'string' || !meta.id) return null;
    const chaptersMeta = Array.isArray(meta.chaptersMeta) ? meta.chaptersMeta : [];
    const chapters = chaptersMeta.map((ch, idx) => {
        const item = {
            title: typeof ch?.title === 'string' && ch.title ? ch.title : `第 ${idx + 1} 章`,
            _lazy: meta.format !== 'pdf',
        };
        if (ch?.page !== undefined) item.page = ch.page;
        return item;
    });
    const stub = {};
    for (const [k, v] of Object.entries(meta)) {
        if (k === 'chaptersMeta' || k === 'chapterCount' || k === 'hasPdf') continue;
        stub[k] = v;
    }
    stub.chapters = chapters;
    if (meta.format === 'pdf') {
        stub._lazyPdf = Boolean(meta.hasPdf);
    } else {
        stub._lazyBody = true;
    }
    return stub;
}

function buildWritePayloads(book) {
    const meta = extractBookMeta(book);
    if (!meta) throw new Error('无效书籍对象');
    const chapters = Array.isArray(book.chapters) ? book.chapters : [];
    if (book.format === 'pdf') {
        if (!book.pdfData?.byteLength) throw new Error('PDF 正文缺失，已保留原文件。');
    } else if (!chapters.length || chapters.some(ch => ch?._lazy ||
        (!Array.isArray(ch?.content) && typeof ch?.content !== 'string'))) {
        throw new Error('书籍正文不完整，已保留原书。');
    }
    const chapterRows = book.format === 'pdf'
        ? []
        : chapters.map((ch, index) => ({
            key: `${book.id}::${index}`,
            bookId: book.id,
            index,
            title: typeof ch?.title === 'string' && ch.title ? ch.title : `第 ${index + 1} 章`,
            content: Array.isArray(ch?.content) ? ch.content : (typeof ch?.content === 'string' ? ch.content : []),
        }));
    const pdfRow = book.format === 'pdf' && book.pdfData?.byteLength
        ? {id: book.id, pdfData: book.pdfData}
        : null;
    return {meta, chapterRows, pdfRow};
}

function txDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
}

function reqPromise(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB request error'));
    });
}

function deleteBookFromStores(stores, bookId) {
    if (stores.meta) stores.meta.delete(bookId);
    if (stores.pdf) stores.pdf.delete(bookId);
    if (stores.legacy) stores.legacy.delete(bookId);
    if (stores.chapters) {
        const index = stores.chapters.index?.('by_book');
        if (index && typeof index.openCursor === 'function') {
            const curReq = index.openCursor(bookId);
            curReq.onsuccess = () => {
                const cursor = curReq.result;
                if (!cursor) return;
                cursor.delete();
                cursor.continue();
            };
        } else if (typeof stores.chapters.openCursor === 'function') {
            const curReq = stores.chapters.openCursor();
            curReq.onsuccess = () => {
                const cursor = curReq.result;
                if (!cursor) return;
                if (cursor.value?.bookId === bookId) cursor.delete();
                cursor.continue();
            };
        }
    }
}

export function createReaderBookDb({dbName, indexedDB: idb = globalThis.indexedDB} = {}) {
    let dbPromise = null;
    let migrationPromise = null;
    let migrationIncomplete = false;

    function forgetConnection(db) {
        db.close?.();
        dbPromise = null;
        migrationPromise = null;
    }

    function openRaw() {
        if (!idb || typeof idb.open !== 'function' || !dbName) {
            return Promise.resolve(null);
        }
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(resolve => {
            try {
                const req = idb.open(dbName, READER_DB_VERSION);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(LEGACY_BOOK_STORE)) {
                        db.createObjectStore(LEGACY_BOOK_STORE, {keyPath: 'id'});
                    }
                    if (!db.objectStoreNames.contains(META_STORE)) {
                        db.createObjectStore(META_STORE, {keyPath: 'id'});
                    }
                    if (!db.objectStoreNames.contains(CHAPTER_STORE)) {
                        const chStore = db.createObjectStore(CHAPTER_STORE, {keyPath: 'key'});
                        chStore.createIndex?.('by_book', 'bookId', {unique: false});
                    }
                    if (!db.objectStoreNames.contains(PDF_STORE)) {
                        db.createObjectStore(PDF_STORE, {keyPath: 'id'});
                    }
                };
                let blocked = false;
                req.onsuccess = () => {
                    const db = req.result;
                    const clear = () => {
                        if (dbPromise === connection) forgetConnection(db);
                    };
                    db.onversionchange = clear;
                    db.onclose = clear;
                    // 升级被旧标签页阻塞时先通知页面，解除后下一次操作可直接复用。
                    if (blocked && dbPromise === connection) {
                        dbPromise = Promise.resolve(db);
                        connection = dbPromise;
                    }
                    resolve(db);
                };
                req.onerror = () => {
                    if (dbPromise === connection) dbPromise = null;
                    resolve(null);
                };
                req.onblocked = () => { blocked = true; resolve(null); };
            } catch {
                queueMicrotask(() => { if (dbPromise === connection) dbPromise = null; });
                resolve(null);
            }
        });
        let connection = dbPromise;
        return dbPromise;
    }

    // 在同一事务中替换目录、正文和 PDF，写入失败时也必须回滚目录。
    function putPayload(tx, {meta, chapterRows, pdfRow}) {
        tx.objectStore(META_STORE).put(meta);
        const chapters = tx.objectStore(CHAPTER_STORE);
        const pdf = tx.objectStore(PDF_STORE);
        if (pdfRow) pdf.put(pdfRow);
        else pdf.delete(meta.id);
        const index = chapters.index('by_book');
        if (typeof index.getAllKeys === 'function') {
            // 只扫描被覆盖书籍的旧键，不读取正文，不重复扫描刚插入的内容。
            const old = index.getAllKeys(meta.id);
            old.onsuccess = () => {
                for (const key of old.result) {
                    if (Number(key.slice(meta.id.length + 2)) >= chapterRows.length) chapters.delete(key);
                }
            };
        } else {
            const request = index.openCursor(meta.id);
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                if (cursor.value.index >= chapterRows.length) cursor.delete();
                cursor.continue();
            };
        }
        for (const row of chapterRows) chapters.put(row);
    }

    const allStores = [META_STORE, CHAPTER_STORE, PDF_STORE, LEGACY_BOOK_STORE];
    async function writeBookToDb(db, book, {ifMissing = false} = {}) {
        const payload = buildWritePayloads(book);
        const tx = db.transaction(allStores, 'readwrite');
        const done = txDone(tx);
        let saved = false;
        const write = () => {
            try {
                putPayload(tx, payload);
                saved = true;
            } catch {
                tx.abort();
            }
        };
        if (ifMissing) {
            const check = tx.objectStore(META_STORE).get(book.id);
            check.onsuccess = () => {
                if (check.result) return;
                const legacy = tx.objectStore(LEGACY_BOOK_STORE).get(book.id);
                legacy.onsuccess = () => { if (!legacy.result) write(); };
            };
        } else {
            write();
        }
        await done;
        return saved;
    }

    // 收集旧主键后逐本迁移。检查新版目录、读取旧版正文、写入与移除旧行必须原子完成。
    async function migrateLegacyCustomBooks(db) {
        if (!db || !db.objectStoreNames.contains(LEGACY_BOOK_STORE)) return 0;
        migrationIncomplete = false;
        const legacyIds = [];
        const listTx = db.transaction(LEGACY_BOOK_STORE, 'readonly');
        const legacyStore = listTx.objectStore(LEGACY_BOOK_STORE);
        if (typeof legacyStore.openCursor !== 'function') return 0;

        await new Promise((resolve, reject) => {
            const curReq = legacyStore.openKeyCursor?.() || legacyStore.openCursor();
            curReq.onsuccess = () => {
                const cursor = curReq.result;
                if (!cursor) return;
                if (cursor.key) legacyIds.push(cursor.key);
                cursor.continue();
            };
            listTx.oncomplete = () => resolve();
            listTx.onerror = () => reject(listTx.error || new Error('Cursor error'));
            listTx.onabort = () => reject(listTx.error || new Error('Cursor aborted'));
        });

        let migrated = 0;
        for (const id of legacyIds) {
            try {
                const tx = db.transaction(allStores, 'readwrite');
                const done = txDone(tx);
                let moved = false;
                const meta = tx.objectStore(META_STORE).get(id);
                meta.onsuccess = () => {
                    if (meta.result) return; // 之前迁移已完成，不能用旧副本覆盖新资料。
                    const old = tx.objectStore(LEGACY_BOOK_STORE);
                    const request = old.get(id);
                    request.onsuccess = () => {
                        const book = request.result;
                        if (!book) return;
                        try {
                            if (book.id !== id || typeof book.title !== 'string') throw new Error('旧书数据异常');
                            putPayload(tx, buildWritePayloads(book));
                            old.delete(id);
                            moved = true;
                        } catch {
                            migrationIncomplete = true;
                            tx.abort?.();
                        }
                    };
                };
                await done;
                if (moved) migrated++;
            } catch {
                migrationIncomplete = true;
            }
        }
        return migrated;
    }

    async function ensureReady() {
        const db = await openRaw();
        if (!db) return null;
        if (!migrationPromise) {
            migrationPromise = migrateLegacyCustomBooks(db).catch(() => { migrationIncomplete = true; });
        }
        await migrationPromise;
        return db;
    }

    return {
        async open() {
            return ensureReady();
        },
        get migrationIncomplete() { return migrationIncomplete; },
        async listBookMeta() {
            const db = await ensureReady();
            if (!db || !db.objectStoreNames.contains(META_STORE)) throw new Error('书架数据库不可用，请关闭旧标签页后重试。');
            const tx = db.transaction(META_STORE, 'readonly');
            return reqPromise(tx.objectStore(META_STORE).getAll());
        },
        async loadChapter(bookId, chapterIndex) {
            const db = await ensureReady();
            if (!db || !bookId || !db.objectStoreNames.contains(CHAPTER_STORE)) return null;
            try {
                const tx = db.transaction(CHAPTER_STORE, 'readonly');
                const row = await reqPromise(tx.objectStore(CHAPTER_STORE).get(`${bookId}::${chapterIndex}`));
                return row || null;
            } catch {
                return null;
            }
        },
        async loadChapterBatch(bookId, indices) {
            if (!Array.isArray(indices) || !indices.length) return [];
            if (!bookId || !indices.every(i => Number.isSafeInteger(i) && i >= 0)) throw Error('无效章节编号');
            const db = await ensureReady();
            if (!db || !db.objectStoreNames.contains(CHAPTER_STORE)) throw Error('书架数据库不可用');
            const store = db.transaction(CHAPTER_STORE, 'readonly').objectStore(CHAPTER_STORE);
            // 所有请求在同一个事务里发出，按目录顺序返回，避免按字符串把第 10 章排在第 2 章前。
            return Promise.all(indices.map(index => reqPromise(store.get(`${bookId}::${index}`))));
        },
        async loadAllChapters(bookId) {
            const db = await ensureReady();
            if (!db || !bookId || !db.objectStoreNames.contains(CHAPTER_STORE)) return [];
            try {
                const tx = db.transaction(CHAPTER_STORE, 'readonly');
                const chStore = tx.objectStore(CHAPTER_STORE);
                const index = chStore.index?.('by_book');
                let rows = [];
                if (index && typeof index.getAll === 'function') {
                    rows = await reqPromise(index.getAll(bookId));
                } else {
                    rows = await new Promise(resolve => {
                        const out = [];
                        const curReq = chStore.openCursor?.();
                        if (!curReq) { resolve([]); return; }
                        curReq.onsuccess = () => {
                            const cursor = curReq.result;
                            if (!cursor) { resolve(out); return; }
                            if (cursor.value?.bookId === bookId) out.push(cursor.value);
                            cursor.continue();
                        };
                        curReq.onerror = () => resolve(out);
                    });
                }
                return (Array.isArray(rows) ? rows : []).sort((a, b) => (a.index || 0) - (b.index || 0));
            } catch {
                return [];
            }
        },
        async loadPdfData(bookId) {
            const db = await ensureReady();
            if (!db || !bookId || !db.objectStoreNames.contains(PDF_STORE)) return null;
            try {
                const tx = db.transaction(PDF_STORE, 'readonly');
                const row = await reqPromise(tx.objectStore(PDF_STORE).get(bookId));
                return row?.pdfData || null;
            } catch {
                return null;
            }
        },
        async saveBook(book, options) {
            const db = await ensureReady();
            if (!db) return false;
            try {
                return await writeBookToDb(db, book, options);
            } catch {
                return false;
            }
        },
        async deleteBook(bookId) {
            const db = await ensureReady();
            if (!db || !bookId) return false;
            const storeNames = [META_STORE, CHAPTER_STORE, PDF_STORE, LEGACY_BOOK_STORE].filter(s => db.objectStoreNames.contains(s));
            if (!storeNames.length) return false;
            try {
                const tx = db.transaction(storeNames, 'readwrite');
                deleteBookFromStores({
                    meta: storeNames.includes(META_STORE) ? tx.objectStore(META_STORE) : null,
                    chapters: storeNames.includes(CHAPTER_STORE) ? tx.objectStore(CHAPTER_STORE) : null,
                    pdf: storeNames.includes(PDF_STORE) ? tx.objectStore(PDF_STORE) : null,
                    legacy: storeNames.includes(LEGACY_BOOK_STORE) ? tx.objectStore(LEGACY_BOOK_STORE) : null,
                }, bookId);
                await txDone(tx);
                return true;
            } catch {
                return false;
            }
        },
        async exportAllBooks() {
            const books = [];
            for await (const book of this.booksForExport()) books.push(book);
            return books;
        },
        async *booksForExport() {
            const db = await ensureReady();
            if (!db || migrationIncomplete) throw new Error('书架尚未完整读取，请稍后再备份。');
            const metas = await this.listBookMeta();
            for (const meta of metas) {
                // 同一本书的目录和内容使用同一个只读事务，避免与另一个标签页的覆盖导入交错。
                const tx = db.transaction([META_STORE, CHAPTER_STORE, PDF_STORE], 'readonly');
                const [latest, rows, pdf] = await Promise.all([
                    reqPromise(tx.objectStore(META_STORE).get(meta.id)),
                    reqPromise(tx.objectStore(CHAPTER_STORE).index('by_book').getAll(meta.id)),
                    reqPromise(tx.objectStore(PDF_STORE).get(meta.id)),
                ]);
                const book = hydrateStubBook(latest);
                if (!book) throw new Error('书架内容已更新，请重新备份。');
                delete book._lazyBody;
                delete book._lazyPdf;
                if (book.format === 'pdf') {
                    if (!pdf?.pdfData?.byteLength) throw new Error('未能读取完整的 PDF，请重试。');
                    book.pdfData = pdf.pdfData;
                } else {
                    rows.sort((a, b) => a.index - b.index);
                    if (!rows.length || rows.length !== book.chapters.length ||
                        rows.some((ch, i) => ch.index !== i || ch.bookId !== book.id ||
                            (!Array.isArray(ch.content) && typeof ch.content !== 'string'))) {
                        throw new Error('章节正文缺失，已停止备份，请重试。');
                    }
                    book.chapters = rows.map(ch => ({title: ch.title, content: ch.content}));
                }
                yield book;
            }
        },
    };
}
