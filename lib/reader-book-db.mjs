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
        if (k === 'chapters' || k === 'pdfData' || k === 'pdfDataBase64' || k === '_blobUrl' || k === '_lazyBody' || k === '_lazyPdf') continue;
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
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
                req.onblocked = () => resolve(null);
            } catch {
                resolve(null);
            }
        });
        return dbPromise;
    }

    async function writeBookToDb(db, book) {
        const {meta, chapterRows, pdfRow} = buildWritePayloads(book);
        const storeNames = [META_STORE, CHAPTER_STORE, PDF_STORE].filter(s => db.objectStoreNames.contains(s));
        const tx = db.transaction(storeNames, 'readwrite');
        const metaStore = tx.objectStore(META_STORE);
        const chStore = tx.objectStore(CHAPTER_STORE);
        const pdfStore = tx.objectStore(PDF_STORE);

        // 先写元数据，再写章节或 PDF；若覆盖旧书且章节变少，删除尾部多余章节 key。
        metaStore.put(meta);
        if (chapterRows.length) {
            for (const row of chapterRows) {
                chStore.put(row);
            }
            const index = chStore.index?.('by_book');
            if (index && typeof index.openCursor === 'function') {
                const curReq = index.openCursor(book.id);
                curReq.onsuccess = () => {
                    const cursor = curReq.result;
                    if (!cursor) return;
                    if (Number(cursor.value?.index) >= chapterRows.length) {
                        cursor.delete();
                    }
                    cursor.continue();
                };
            }
        }
        if (pdfRow) {
            pdfStore.put(pdfRow);
        }
        await txDone(tx);
        return true;
    }

    // 游标逐本迁移 v1 custom_books -> v2 拆分存储，绝不调用 custom_books.getAll()；
    // 每本书必须在其写入事务 oncomplete 后才从 custom_books 删除，确保断电零丢失。
    async function migrateLegacyCustomBooks(db) {
        if (!db || !db.objectStoreNames.contains(LEGACY_BOOK_STORE)) return 0;
        const legacyIds = [];
        const listTx = db.transaction(LEGACY_BOOK_STORE, 'readonly');
        const legacyStore = listTx.objectStore(LEGACY_BOOK_STORE);
        if (typeof legacyStore.openCursor !== 'function') return 0;

        await new Promise((resolve, reject) => {
            const curReq = legacyStore.openCursor();
            curReq.onsuccess = () => {
                const cursor = curReq.result;
                if (!cursor) return;
                if (cursor.key) legacyIds.push(cursor.key);
                cursor.continue();
            };
            listTx.oncomplete = () => resolve();
            listTx.onerror = () => reject(listTx.error || new Error('Cursor error'));
            listTx.onabort = () => reject(listTx.error || new Error('Cursor aborted'));
        }).catch(() => {});

        let migrated = 0;
        for (const id of legacyIds) {
            try {
                const readTx = db.transaction(LEGACY_BOOK_STORE, 'readonly');
                const book = await reqPromise(readTx.objectStore(LEGACY_BOOK_STORE).get(id));
                if (!book || typeof book.id !== 'string' || typeof book.title !== 'string') continue;

                // 只有已写入新版存储并完成落盘校验，才移除旧表中的对应记录
                await writeBookToDb(db, book);
                const verifyTx = db.transaction(META_STORE, 'readonly');
                const savedMeta = await reqPromise(verifyTx.objectStore(META_STORE).get(book.id));
                if (!savedMeta) continue;

                const delTx = db.transaction(LEGACY_BOOK_STORE, 'readwrite');
                delTx.objectStore(LEGACY_BOOK_STORE).delete(id);
                await txDone(delTx);
                migrated += 1;
            } catch {
                // 单本失败保留在 custom_books 中等待下次迁移，不丢数据
            }
        }
        return migrated;
    }

    async function ensureReady() {
        const db = await openRaw();
        if (!db) return null;
        if (!migrationPromise) {
            migrationPromise = migrateLegacyCustomBooks(db).catch(() => 0);
        }
        await migrationPromise;
        return db;
    }

    return {
        async open() {
            return ensureReady();
        },
        async listBookMeta() {
            const db = await ensureReady();
            if (!db || !db.objectStoreNames.contains(META_STORE)) return [];
            try {
                const tx = db.transaction(META_STORE, 'readonly');
                const list = await reqPromise(tx.objectStore(META_STORE).getAll());
                return Array.isArray(list) ? list : [];
            } catch {
                return [];
            }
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
        async saveBook(book) {
            const db = await ensureReady();
            if (!db) return false;
            try {
                await writeBookToDb(db, book);
                return true;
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
            const db = await ensureReady();
            if (!db) return [];
            const metas = await this.listBookMeta();
            const books = [];
            for (const meta of metas) {
                const book = hydrateStubBook(meta);
                if (!book) continue;
                delete book._lazyBody;
                delete book._lazyPdf;
                if (book.format === 'pdf') {
                    const pdfData = await this.loadPdfData(book.id);
                    if (pdfData) book.pdfData = pdfData;
                } else {
                    const chRows = await this.loadAllChapters(book.id);
                    if (chRows.length) {
                        book.chapters = chRows.map(ch => ({
                            title: ch.title,
                            content: Array.isArray(ch.content) ? ch.content : [],
                        }));
                    } else {
                        book.chapters = book.chapters.map(ch => ({title: ch.title, content: []}));
                    }
                }
                books.push(book);
            }
            return books;
        },
    };
}
