import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {readerAccountKey, readerAccountStorage} from '../lib/reader-account.mjs';
import * as learningBackup from '../lib/study-backup.mjs';
import * as readerBackup from '../lib/reader-backup.mjs';
import * as readerRecords from '../lib/reader-records.mjs';
import * as bookSoundscape from '../lib/book-soundscape.mjs';
const source=readFileSync(new URL('../reader.js',import.meta.url),'utf8');

function readerTargetFixture(search) {
    const opened = [], jumped = [], frames = [];
    const state = {books: {prince: {}}, dbLoaded: false};
    let loaded;
    const window = {location: new URL('/reader.html' + search, 'https://lanmaospace-app.pages.dev'), history: {replaceState() {}}};
    const context = vm.createContext({
        window, state, URL, URLSearchParams, readerSessionActive: true,
        loadSavedSettings() {}, loadBookmarks() {}, loadHighlights() {}, applySettings() {}, bindEvents() {}, hideMenu() {},
        initCustomBooksStorage(callback) { loaded = callback; }, finishCustomBooksLoad() {},
        loadBookProgress: () => ({chapterIndex: 1, page: 7}), loadSavedProgress: () => ({bookId: 'large'}),
        getBookHighlights: id => [{id: id + '-mark'}],
        jumpToHighlight: mark => jumped.push(mark.id), afterChapterReady: fn => frames.push(fn),
        requestAnimationFrame: fn => frames.push(fn),
        switchView(view, bookId, chapter, page) {
            state.activeView = view;
            state.currentBookId = bookId;
            if (view === 'reader') opened.push([bookId, chapter, page]);
        },
    });
    vm.runInContext(source.slice(source.indexOf('    function init()'), source.indexOf('    function replaceTopLocation(')) + '\ninit();', context);
    return {opened, jumped, open: window.__lanmaoOpenReaderTarget, load(books) {
        Object.assign(state.books, books);
        state.dbLoaded = true;
        loaded(true);
        while (frames.length) frames.shift()();
    }};
}

test('预热书架直达大文件等本机数据库就绪，沿用书籍进度并定位最后指定的划线', () => {
    const reader = readerTargetFixture('?shell=1');
    assert.equal(reader.open('?book=first'), true);
    assert.equal(reader.open('?book=second&chapter=5&highlight=second-mark'), true);
    assert.deepEqual(reader.opened, []);
    reader.load({first: {}, second: {}});
    assert.deepEqual(reader.opened, [['second', 5, 1]], '指定其他章节时不能把旧章节的页码带过去');
    assert.deepEqual(reader.jumped, ['second-mark']);
});

test('冷启动和复用书架的继续阅读均等待本机大书就绪，不回退到默认书', () => {
    for (const initial of [true, false]) {
        const reader = readerTargetFixture(initial ? '?view=read&shell=1' : '?shell=1');
        if (!initial) assert.equal(reader.open('?view=read'), true);
        assert.deepEqual(reader.opened, []);
        reader.load({large: {}});
        assert.deepEqual(reader.opened, [['large', 1, 7]]);
    }
});

test('冷启动的旧书延迟读入后不能覆盖刚打开的新书，也不能跳到上一次划线', () => {
    const reader = readerTargetFixture('?book=large&shell=1');
    assert.equal(reader.open('?book=prince&highlight=prince-mark'), true);
    assert.equal(reader.open('?book=prince&page=20'), true);
    reader.load({large: {}});
    assert.deepEqual(reader.opened, [['prince', 1, 7], ['prince', 1, 20]]);
    assert.deepEqual(reader.jumped, []);
});

function backupFixture(database = null) {
    const storage = new Map();
    const localMap = new Map();
    const notices = [];
    let fileTask;
    const localStorageObj = {
        get length() { return localMap.size; },
        key: i => [...localMap.keys()][i] ?? null,
        getItem: k => localMap.get(k) ?? null,
        setItem: (k, v) => localMap.set(k, String(v)),
        removeItem: k => localMap.delete(k),
    };
    const c = {
        state: {books: {}, bookmarks: {}, highlights: {}, settings: {fontSize:18,volumeKeyEnabled:false,soundEnabled:true}},
        STORAGE_KEY_HIGHLIGHTS:'highlights', STORAGE_KEY_SETTINGS:'settings', readerRecords,
        updateHighlightCountBadge() {}, renderHighlightsList() {}, applyChapterHighlights() {}, applySettings() {},
        readerStorage: {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value)},
        STORAGE_KEY_BOOK_PROGRESS: 'positions', STORAGE_KEY_PROGRESS: 'recent', STORAGE_KEY_CUSTOM_BOOKS: 'books',
        STORAGE_KEY_BOOKMARKS: 'bookmarks',
        STORAGE_KEY_BOOK_SOUNDS: bookSoundscape.BOOK_SOUNDSCAPE_KEY,
        readerSessionActive:true, readerUserId:"fixture",
        loadLearningBackup:async()=>learningBackup, loadReaderBackup:async()=>readerBackup,
        loadBookSoundscape:async()=>bookSoundscape,
        dbInstance: database, window: {confirm:()=>true,localStorage:localStorageObj}, console: {warn() {}}, atob,
        FileReader: class {
            readAsText(data) { fileTask = this.onload({target: {result: JSON.stringify(data)}}); }
        },
        showToast: message => notices.push(message),
        updateBookmarkCountBadge() {}, updateBookmarkButtonState() {},
        renderBookmarksList() {}, refreshBookshelf() {},
    };
    vm.createContext(c);
    vm.runInContext(source.slice(source.indexOf('    const storedTextBooks ='), source.indexOf('    function saveCustomBook(')), c);
    for (const [from, to] of [
        ['saveSettings', 'loadBookProgress'],
        ['saveBookmarks', 'getBookBookmarks'],
        ['isGutenbergArchive', 'initCustomBooksStorage'],
        ['saveCustomBook', 'confirmDeleteCustomBook'],
        ['showPdfImportResult', 'setImportingState'],
    ]) {
        vm.runInContext(source.slice(source.indexOf('    function ' + from + '('), source.indexOf('    function ' + to + '(')), c);
    }
    vm.runInContext(source.slice(source.indexOf('    async function saveHighlights('), source.indexOf('    // 仅文字书籍')), c);
    vm.runInContext('finishCustomBooksLoad();', c);
    return {c, storage, localMap, notices, async restore(data) {
        c.importBookshelfBackup({app: 'lanmao-reader-backup', customBooks: [], ...data});
        await fileTask;
    }};
}

test('备份用完整正文替换古登堡旧书目，书签写入失败会单独报告', async () => {
    const {c, storage, notices, restore} = backupFixture();
    const id = 'gb_1';
    const existing = {id, title: '书名（书目）', chapters: [{title: '前言与原著文献说明', content: ['旧书目']}]};
    const book = {id, title: '书名', chapters: [{title: '第一章', content: ['正文']}]};
    c.state.books[id] = existing;
    storage.set('books', JSON.stringify([existing]));
    storage.set('bookmarks', '{}');
    const write = c.readerStorage.setItem;
    c.readerStorage.setItem = (key, value) => {
        if (key === 'bookmarks') throw new Error('Quota');
        return write(key, value);
    };
    await restore({customBooks: [book], bookmarks: {[id]: [{id: 'bookmark', chapterIndex: 0}]}});
    assert.equal(c.state.books[id].chapters[0].content[0], '正文');
    assert.equal(JSON.parse(storage.get('books'))[0].chapters[0].content[0], '正文');
    assert.equal(storage.get('bookmarks'), '{}');
    assert.match(notices.at(-1), /已保存 1 本书.*书签未能写入本机/);
    assert.doesNotMatch(notices.at(-1), /阅读记录已合并/);
});

test('备份恢复按 updatedAt 合并每本书专属声景并保留更新的本机方案', async () => {
    const {c, restore} = backupFixture();
    const ls = c.window.localStorage;
    bookSoundscape.saveBookSound(ls, 'fixture', 'book-local-newer', {sceneId: 'campfire', weather: true}, 500);
    bookSoundscape.saveBookSound(ls, 'fixture', 'book-backup-newer', {sceneId: 'waves'}, 100);
    await restore({
        customBooks: [],
        bookSounds: {
            'book-local-newer': {sceneId: 'stream', updatedAt: 200},
            'book-backup-newer': {sceneId: 'night-train', tracks: [{id: 'rain-light', level: 50}, {id: '', level: 0}], weather: true, updatedAt: 900},
            'book-new': {sceneId: 'rain-medium', updatedAt: 300},
            'book-bad': {sceneId: '__local__', updatedAt: 999},
        },
    });
    assert.equal(bookSoundscape.getBookSound(ls, 'fixture', 'book-local-newer')?.sceneId, 'campfire');
    assert.equal(bookSoundscape.getBookSound(ls, 'fixture', 'book-backup-newer')?.sceneId, 'night-train');
    assert.equal(bookSoundscape.getBookSound(ls, 'fixture', 'book-backup-newer')?.weather, true);
    assert.equal(bookSoundscape.getBookSound(ls, 'fixture', 'book-new')?.sceneId, 'rain-medium');
    assert.equal(bookSoundscape.getBookSound(ls, 'fixture', 'book-bad'), null);
});

test('网络直链拒绝网页与无效 PDF，保留显式书名并等待实际保存', async () => {
    const saved = [];
    const notices = [];
    const customUrlInput = {value: 'https://example.com/book.txt'};
    const customTitleInput = {value: '论文 Method V2.0'};
    const customFetchBtn = {addEventListener(type, handler) { this.click = handler; }};
    const customCancelBtn = {addEventListener(type, handler) { this.click = handler; }};
    let closed = 0;
    let response;
    let writable = true;
    const context = vm.createContext({
        URL, AbortController, TextDecoder, clearTimeout, setTimeout, customFetchBtn, customCancelBtn, customUrlInput, customTitleInput,
        fetch: async (...args) => typeof response === 'function' ? response(...args) : response,
        saveOnlineBook: async book => { if (writable) saved.push(book); return writable; },
        showToast: message => notices.push(message), closeDrawer: () => closed++,
        refreshBookshelf() {},
    });
    const decoder = source.indexOf('    function decodeBookText(');
    const parser = source.indexOf('    function parseUploadedFile(');
    vm.runInContext(source.slice(decoder, parser), context);
    vm.runInContext(source.slice(parser, source.indexOf('\n    }', parser) + 6), context);
    const imports = source.indexOf('        // 自定义直链导入逻辑');
    vm.runInContext(source.slice(imports, source.indexOf('\n    }', imports)), context);
    function respond(body, type) {
        response = new Response(body, {headers: {'Content-Type': type}});
    }
    respond('<html>下载失败</html>', 'text/html');
    await customFetchBtn.click();
    assert.match(notices.at(-1), /返回的是网页/);
    respond('<!doctype html><html>下载失败</html>', 'text/plain');
    await customFetchBtn.click();
    assert.match(notices.at(-1), /没有取到可阅读的文本/);
    customUrlInput.value = 'https://example.com/wrong.pdf?download=1';
    respond('下载失败', 'application/octet-stream');
    await customFetchBtn.click();
    assert.match(notices.at(-1), /缺少有效的 PDF 文件头/);
    assert.equal(saved.length, 0);
    assert.equal(closed, 0);
    customUrlInput.value = 'https://example.com/book.txt';
    respond('第一章\n这里是正文', 'text/plain');
    await customFetchBtn.click();
    assert.equal(saved[0].title, '论文 Method V2.0');
    assert.equal(saved[0].chapters[0].content[0], '这里是正文');
    customUrlInput.value = 'https://example.com/thesis.pdf?download=1';
    customTitleInput.value = '';
    respond('%PDF-1.7', 'application/octet-stream');
    await customFetchBtn.click();
    assert.equal(saved[1].title, 'thesis');
    assert.equal(saved[1].format, 'pdf');
    writable = false;
    customUrlInput.value = 'https://example.com/another.txt';
    respond('这里是另一份正文', 'text/plain');
    await customFetchBtn.click();
    assert.match(notices.at(-1), /未能保存到本机/);
    assert.equal(saved.length, 2);
    assert.equal(closed, 2);
    assert.equal(customFetchBtn.disabled, false);

    writable = true;
    respond(Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]), 'text/plain; charset=gbk');
    await customFetchBtn.click();
    assert.equal(saved[2].chapters[0].content[0], '中文');
    response = new Response('ignored', {headers: {'Content-Length': String(26 * 1024 * 1024)}});
    await customFetchBtn.click();
    assert.match(notices.at(-1), /最多支持 25 MB/);
    let streamCanceled = false;
    response = new Response(new ReadableStream({
        pull(controller) { controller.enqueue(new Uint8Array(13 * 1024 * 1024)); },
        cancel() { streamCanceled = true; },
    }));
    await customFetchBtn.click();
    assert.equal(streamCanceled, true);
    assert.match(notices.at(-1), /最多支持 25 MB/);
    response = (url, {signal}) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {once: true});
    });
    const pending = customFetchBtn.click();
    assert.equal(customCancelBtn.hidden, false);
    customCancelBtn.click();
    await pending;
    assert.match(notices.at(-1), /已取消下载/);
    assert.equal(customFetchBtn.disabled, false);
    let expire;
    context.setTimeout = callback => { expire = callback; };
    context.clearTimeout = () => {};
    const stalled = customFetchBtn.click();
    expire();
    await stalled;
    assert.match(notices.at(-1), /下载超时/);
});

test('书架记录按账号读写，写入失败时普通书签和划线操作保留原数据', async () => {
    const {c, storage, notices} = backupFixture();
    const disk = c.readerStorage;
    c.readerStorage = readerAccountStorage(disk, 'account-a');
    const bookmarksStart = source.indexOf('    function loadBookmarks(');
    const bookmarksEnd = source.indexOf('    function updateBookmarkButtonState(');
    vm.runInContext(source.slice(bookmarksStart, bookmarksEnd), c);
    c.state.currentBookId = 'prince';
    c.state.currentChapterIndex = 0;
    c.state.currentPage = 1;
    const bookmark = {id: 'mine', chapterIndex: 0, page: 1};
    c.state.bookmarks = {prince: [bookmark]};
    assert.equal(c.saveBookmarks(), true);
    storage.set('bookmarks', '{"legacy":[]}');
    c.readerStorage = readerAccountStorage(disk, 'account-b');
    c.state.bookmarks = {};
    c.loadBookmarks();
    assert.deepEqual(c.state.bookmarks, {});
    assert.notEqual(readerAccountKey('lanmao_reader_db_v1', 'account-a'), readerAccountKey('lanmao_reader_db_v1', 'account-b'));

    c.readerStorage = readerAccountStorage(disk, 'account-a');
    c.loadBookmarks();
    assert.equal(c.state.bookmarks.prince[0].id, 'mine');
    c.readerStorage.setItem('highlights',JSON.stringify({prince:[{id:'mark',exact:'标注'}]}));
    c.readerStorage.setItem = () => { throw new Error('Quota'); };
    c.toggleBookmark();
    assert.match(notices.at(-1), /书签未能移除/);
    assert.equal(c.state.bookmarks.prince[0].id, 'mine');
    c.removeBookmark('mine');
    assert.match(notices.at(-1), /书签未能移除/);
    assert.equal(c.state.bookmarks.prince[0].id, 'mine');
    c.state.bookmarks.prince = [];
    c.state.currentBook = {chapters: [{title: '第一章', content: ['正文']}]};
    c.state.settings = {mode: 'flip'};
    c.document = {getElementById() { return null; }};
    c.calculateReadingProgress = () => 0;
    c.toggleBookmark();
    assert.match(notices.at(-1), /书签未能保存/);
    assert.equal(c.state.bookmarks.prince.length, 0);

    c.STORAGE_KEY_HIGHLIGHTS = 'highlights';
    c.updateHighlightCountBadge = () => {};
    c.state.highlights = {prince: [{id: 'mark', exact: '标注'}]};
    vm.runInContext(source.slice(source.indexOf('    async function removeHighlight('), source.indexOf('    function jumpToHighlight(')), c);
    await c.removeHighlight('mark');
    assert.match(notices.at(-1), /划线未能移除/);
    assert.equal(c.state.highlights.prince[0].id, 'mark');
});

test('恢复旧书架备份保留较新或无日期的本机进度，新位置及书签可补入', async () => {
    const {c, storage, restore} = backupFixture();
    storage.set('positions', JSON.stringify({same: {chapterIndex: 8, timestamp: 90}, legacy: {chapterIndex: 6}, newer: {chapterIndex: 2, timestamp: 20}}));
    storage.set('recent', JSON.stringify({bookId: 'same', chapterIndex: 8, timestamp: 90}));
    c.state.bookmarks.same = [{id: 'still-here'}, {id: 'overlap', excerpt: '本机'}];
    await restore({
        bookProgress: {same: {chapterIndex: 3, timestamp: 30}, legacy: {chapterIndex: 1, timestamp: 80}, newer: {chapterIndex: 4, timestamp: 70}},
        lastProgress: {bookId: 'old-only', chapterIndex: 7, timestamp: 35},
        bookmarks: {same: [{id: 'overlap', excerpt: '备份'}, {id: 'from-backup'}, {id: 'from-backup'}]},
    });
    const positions = JSON.parse(storage.get('positions'));
    assert.equal(positions.same.chapterIndex, 8);
    assert.equal(positions.legacy.chapterIndex, 6);
    assert.equal(positions.newer.chapterIndex, 4);
    assert.equal(positions['old-only'].chapterIndex, 7);
    assert.equal(JSON.parse(storage.get('recent')).bookId, 'same');
    assert.deepEqual(Array.from(c.state.bookmarks.same, item => item.id), ['still-here', 'overlap', 'from-backup']);
    assert.equal(c.state.bookmarks.same[1].excerpt, '本机');
    storage.delete('recent');
    await restore({lastProgress: {bookId: 'old-only', chapterIndex: 7, timestamp: 35}});
    assert.equal(JSON.parse(storage.get('recent')).bookId, 'same', '缺失快捷入口时仍以分书记录中较新的位置为准');
    storage.delete('recent');
    storage.delete('positions');
    await restore({lastProgress: {bookId: 'old-only', chapterIndex: 7, timestamp: 35}});
    assert.equal(JSON.parse(storage.get('recent')).bookId, 'old-only');
});

test('PDF 只有在 IndexedDB 完成后才算保存，失败仍可临时阅读', async () => {
    const book = {id: 'pdf', title: '测试', format: 'pdf', chapters: [], pdfData: new ArrayBuffer(8)};
    const {c, storage, notices, restore} = backupFixture();
    assert.equal(await new Promise(resolve => c.saveCustomBook(book, resolve)), false);
    assert.equal(c.state.books.pdf, book);
    assert.equal(storage.has('books'), false);
    await restore({customBooks: [
        {id: 'missing', title: '缺少正文', format: 'pdf'},
        {id: 'pdf-backup', title: '有正文', format: 'pdf', pdfDataBase64: 'JVBERg=='},
    ]});
    assert.match(notices.at(-1), /已保存 0 本书.*2 本未能保存/);
    assert.equal(Object.hasOwn(c.state.books, 'missing'), false);

    let tx;
    const durable = backupFixture({transaction() { tx = {objectStore: () => ({put: () => ({})})}; return tx; }});
    const results = [];
    durable.c.saveCustomBook(book, saved => results.push(saved));
    assert.deepEqual(results, []);
    tx.oncomplete();
    assert.deepEqual(results, [true]);
    durable.c.saveCustomBook(book, saved => results.push(saved));
    tx.onabort();
    assert.deepEqual(results, [true, false]);
});

test('文本书仅在写库完成且离开正文后换成目录，不改动共享章节或未保存的原文', async () => {
    const {c} = backupFixture();
    let committed = false;
    c.bookDb = {saveBook: async () => committed, loadChapter: async () => null};
    const original = [{title: '开篇', content: ['需要保留的正文']}];
    const book = {id:'local', title:'本机书', chapters: original};
    const save = () => new Promise(resolve => c.saveCustomBook(book, resolve));
    assert.equal(await save(), false);
    c.unloadStoredBook(book);
    assert.equal(book.chapters, original);
    committed = true;
    c.state.activeView = 'reader';
    c.state.currentBook = book;
    assert.equal(await save(), true);
    assert.equal(book.chapters, original);
    c.state.activeView = 'bookshelf';
    c.unloadStoredBook(book);
    assert.equal(book.chapters[0]._lazy, true);
    assert.equal(book.chapters[0].content, undefined);
    assert.equal(original[0].content[0], '需要保留的正文');
});

test('读取远处章节只保留当前位置附近的副本，过期预取不能重新占用书架内存', async () => {
    const book = {id: 'book', chapters: Array.from({length: 20}, () => ({_lazy: true}))};
    const state = {currentBook: book, activeView: 'reader', currentChapterIndex: 0, settings: {mode: 'flip'}};
    let release;
    const context = vm.createContext({state, bookDb: {
        async loadChapter(bookId, index) {
            if (index === 2) await new Promise(resolve => { release = resolve; });
            return {bookId, index, content: ['第 ' + index + ' 章']};
        },
    }});
    vm.runInContext(source.slice(source.indexOf('    const chapterLoads ='), source.indexOf('    function prefetchNextChapter(')), context);
    const first = await context.ensureChapterLoaded(book, 0);
    const pending = context.ensureChapterLoaded(book, 2);
    state.currentChapterIndex = 19;
    await context.ensureChapterLoaded(book, 19);
    assert.equal(book.chapters[0]._lazy, true);
    assert.equal(first.content[0], '第 0 章');
    assert.equal(book.chapters[19].content[0], '第 19 章');
    state.activeView = 'bookshelf';
    context.releaseDistantChapters();
    release();
    await pending;
    assert.ok(book.chapters.every(chapter => chapter._lazy && !chapter.content));
});

test('PDF 仅在持久化成功且可重新读取时释放二进制，临时阅读和打开中的文档不被提前释放', async () => {
    const {c} = backupFixture();
    const bytes = new TextEncoder().encode('%PDF-1.4').buffer;
    let committed = false;
    c.bookDb = {saveBook: async () => committed, loadPdfData: async () => bytes};
    const book = {id:'large', title:'大文件', format:'pdf', pdfData:bytes};
    const save = () => new Promise(resolve => c.saveCustomBook(book, resolve));
    assert.equal(await save(), false);
    assert.equal(book.pdfData, bytes);
    committed = true;
    c.state.activeView = 'reader';
    c.state.currentBook = book;
    assert.equal(await save(), true);
    assert.equal(book.pdfData, bytes);
    book._blobUrl = 'blob:test';
    assert.equal(await save(), true);
    assert.equal(book.pdfData, null);
    assert.equal(book._lazyPdf, true);
    c.state.activeView = 'bookshelf';
    c.state.currentBook = null;
    const restored = {id:'copy',format:'pdf',pdfData:bytes};
    assert.equal(await c.saveOnlineBook(restored), true);
    assert.equal(restored.pdfData, null);
    assert.equal(await c.bookDb.loadPdfData(restored.id), bytes);
});

test('备份合并不同存储位置的书籍，恢复后仍有完整 PDF 正文', async () => {
    const pdf = {id: 'pdf', title: '测试 PDF', format: 'pdf', chapters: [], pdfData: new TextEncoder().encode('%PDF-1.4').buffer};
    const {pdfData, ...pdfMirror} = pdf;
    const database = {transaction() {return {objectStore: () => ({getAll() {
        const request = {result: [pdf]};
        queueMicrotask(() => request.onsuccess());
        return request;
    }})};}};
    const {c, storage, notices} = backupFixture(database);
    storage.set('books', JSON.stringify([{id: 'txt', title: '镜像正文', chapters: [{title: '第一章', content: ['可恢复正文']}]}, pdfMirror]));
    c.state.books = {pdf: pdfMirror, missing: {id: 'missing', title: '旧 PDF', format: 'pdf', chapters: []}};
    let backupBlob;
    Object.assign(c, {Blob, btoa, setTimeout() {}, BUILTIN_BOOKS: {}, STORAGE_KEY_SETTINGS: 'settings', readerSessionActive: true,
        URL: {createObjectURL: blob => {backupBlob = blob; return 'blob:fake';}},
        document: {createElement: () => ({click() {}}), body: {appendChild() {}, removeChild() {}}}});
    vm.runInContext(source.slice(source.indexOf('    async function exportBookshelfBackup('), source.indexOf('    function showPdfImportResult(')), c);
    await c.exportBookshelfBackup();
    const backup = JSON.parse(await backupBlob.text());
    assert.deepEqual(backup.customBooks.map(book => book.id), ['txt', 'pdf']);
    assert.equal(backup.customBooks[1].pdfDataBase64, btoa('%PDF-1.4'));
    assert.match(notices.at(-1), /1 本 PDF 缺少正文/);
    assert.match(notices.at(-1), /已发起下载/);
    assert.doesNotMatch(notices.at(-1), /已导出|已保存/);

    const target = backupFixture({transaction() {
        const tx = {objectStore: () => ({put() { queueMicrotask(() => tx.oncomplete()); return {}; }})};
        return tx;
    }});
    await target.restore({customBooks: backup.customBooks});
    assert.equal(target.c.state.books.txt.chapters[0].content[0], '可恢复正文');
    assert.deepEqual([...new Uint8Array(target.c.state.books.pdf.pdfData)], [...new Uint8Array(pdfData)]);
});

test('安卓备份等候保存回执，取消与失败都不能报成功，重复点击不启动第二次保存', async () => {
    const {c, notices} = backupFixture();
    c.BUILTIN_BOOKS = {};
    let finish, saves = 0;
    c.window.LanmaoExport = {maxBytes: 64 * 1024 * 1024, saveBlob() {
        saves++;
        return new Promise(resolve => { finish = resolve; });
    }};
    vm.runInContext(source.slice(source.indexOf('    async function exportBookshelfBackup('), source.indexOf('    function showPdfImportResult(')), c);
    const saving = c.exportBookshelfBackup();
    await new Promise(resolve => setImmediate(resolve));
    await c.exportBookshelfBackup();
    assert.equal(saves, 1);
    assert.doesNotMatch(notices.join(' '), /备份已保存|备份已导出/);
    finish('cancel');
    await saving;
    assert.match(notices.at(-1), /已取消保存/);
    c.window.LanmaoExport.saveBlob = async () => 'error';
    await c.exportBookshelfBackup();
    assert.match(notices.at(-1), /保存失败/);
    c.window.LanmaoExport.saveBlob = async () => 'done';
    await c.exportBookshelfBackup();
    assert.match(notices.at(-1), /备份已保存/);
});

test('安卓超限书目须确认才能排除，分卷中途取消时提示已保存卷数', async () => {
    const {c, notices} = backupFixture();
    c.BUILTIN_BOOKS = {};
    const saved = [];
    c.window.LanmaoExport = {maxBytes: 2048, async saveBlob(file, name) {
        saved.push({file, name});
        return saved.length === 1 ? 'done' : 'cancel';
    }};
    for (const id of ['a', 'b', 'huge']) c.state.books[id] = {
        id, title:id, chapters:[{title:'第 1 章', content:['文'.repeat(id === 'huge' ? 1024 : 400)]}],
    };
    let confirmation;
    c.window.confirm = text => { confirmation = text; return false; };
    vm.runInContext(source.slice(source.indexOf('    async function exportBookshelfBackup('), source.indexOf('    function showPdfImportResult(')), c);
    await c.exportBookshelfBackup();
    assert.match(confirmation, /《huge》/);
    assert.equal(saved.length, 0);
    c.window.confirm = () => true;
    await c.exportBookshelfBackup();
    assert.match(saved[0].name, /partial-part-1-of-2\.json$/);
    assert.equal(JSON.parse(await saved[0].file.text()).omittedBooks[0].id, 'huge');
    assert.match(notices.at(-1), /已保存前 1 卷.*尚不完整/);
});

test('旧书架单独备份并保留原件，当前书架数据不会混入，另一账号不能重复认领', async () => {
    const {c, storage} = backupFixture();
    const ownerKey = 'legacy-owner';
    const oldBook = {id: 'legacy-idb-book', title: '旧书', chapters: [{title: '第一章', content: ['旧正文']}]};
    c.state.books = {accountBook: {id: 'accountBook', title: '已隔离的新资料', chapters: []}};
    c.state.bookmarks = {accountBook: [{id: 'new-mark'}]};
    const oldBookmarks = JSON.stringify({'legacy-idb-book': [{id: 'old-mark'}]});
    storage.set('bookmarks', oldBookmarks);
    let blob;
    Object.assign(c, {
        Blob, btoa, setTimeout() {}, BUILTIN_BOOKS: {}, STORAGE_KEY_SETTINGS: 'settings', STORAGE_KEY_HIGHLIGHTS: 'highlights',
        LEGACY_OWNER_KEY: ownerKey, readerSessionActive: true, readerUserId: 'a',
        URL: {createObjectURL: value => { blob = value; return 'blob:test'; }},
        document: {createElement: () => ({click() {}}), body: {appendChild() {}, removeChild() {}}},
    });
    c.window.localStorage = c.readerStorage;
    vm.runInContext(source.slice(source.indexOf('    async function exportBookshelfBackup('), source.indexOf('    function showPdfImportResult(')), c);
    await c.exportBookshelfBackup({books: [oldBook]});
    const data = JSON.parse(await blob.text());
    assert.deepEqual(data.customBooks.map(book => book.id), [oldBook.id]);
    assert.deepEqual(data.bookmarks, JSON.parse(oldBookmarks));
    assert.equal(storage.get('bookmarks'), oldBookmarks);
    assert.equal(storage.get(ownerKey), 'a');
    c.readerUserId = 'b';
    blob = null;
    await assert.rejects(c.exportBookshelfBackup({books: [oldBook]}), /unavailable/);
    assert.equal(blob, null);
    assert.equal(storage.get(ownerKey), 'a');
});

async function onlineSearch(name, nextFunction, searchResults, download, save = true) {
    const cards = [];
    const saved = [];
    const notices = [];
    const context = vm.createContext({
        resultsContainer: {appendChild: card => cards.push(card)}, state: {books: {}},
        document: {createElement() {
            const button = {addEventListener: (_, handler) => {button.click = handler;}};
            return {button, querySelector: () => button};
        }},
        getCoverThemeByTitle: () => '', escapeHtml: String,
        fetch: async url => url.endsWith('/qa.txt') ? download() : {ok: true, json: async () => searchResults},
        parseUploadedFile: (_, text) => ({chapters: [{title: '正文', content: [text]}]}),
        saveOnlineBook: async book => {if (save) saved.push(book); return save;},
        refreshBookshelf() {},
        showToast: text => notices.push(text), console: {error() {}},
    });
    const start = source.indexOf('    async function ' + name + '(');
    vm.runInContext(source.slice(source.indexOf('    function isGutenbergArchive('), source.indexOf('    function initCustomBooksStorage(')), context);
    const end = source.indexOf(nextFunction, start);
    vm.runInContext(source.slice(start, end), context);
    await context[name]('test');
    return {cards, saved, notices, context};
}

test('古登堡的网络错误、HTTP 错误和 HTML 回退均不保存，成功时才显示已保存', async () => {
    const results = {results: [{id: 8, title: '测试书', formats: {'text/plain': 'https://gutenberg.invalid/qa.txt'}}]};
    const setup = (download, save) => onlineSearch('performGutenbergSearch', '        // 渲染开源小说', results, download, save);
    for (const download of [
        () => {throw new Error('Network');},
        () => ({ok: false}),
        () => ({ok: true, text: async () => '<!doctype html><html>Error</html>'}),
    ]) {
        const f = await setup(download);
        await f.cards[0].button.click();
        assert.equal(f.saved.length, 0);
        assert.equal(f.cards[0].button.disabled, false);
        assert.equal(f.cards[0].button.textContent, '重试导入');
    }
    const content = () => ({ok: true, text: async () => '有效正文'});
    const storageFailure = await setup(content, false);
    await storageFailure.cards[0].button.click();
    assert.equal(storageFailure.cards[0].button.disabled, false);
    assert.match(storageFailure.notices.at(-1), /未能保存/);
    const f = await setup(content);
    await f.cards[0].button.click();
    assert.equal(f.saved[0].chapters[0].content[0], '有效正文');
    assert.equal(f.cards[0].button.textContent, '✓ 正文已在书架中');
});

test('Open Library 书目和已有节选在入库后都有明确的内容标签', async () => {
    const f = await onlineSearch('performOpenLibrarySearch', '        // 自定义直链导入逻辑', {docs: [
        {key: '/works/OL123W', title: '测试书', author_name: ['作者']},
    ]});
    assert.match(f.cards[0].innerHTML, /https:\/\/openlibrary\.org\/works\/OL123W/);
    await f.cards[0].button.click();
    assert.equal(f.saved[0].title, '测试书（书目）');
    assert.equal(f.saved[0].tag, '书目 · 无正文');
    const excerpt = f.context.labelShelfEdition({id: 'curated_sanguo', title: '三国演义'});
    assert.equal(excerpt.title, '三国演义（节选）');
    assert.equal(f.context.labelShelfEdition(excerpt).title, excerpt.title);
});

test('第一次打开在线找书时，结果容器里只有注释也会显示节选', () => {
    let click;
    let renders = 0;
    const results = {hasChildNodes: () => true, firstElementChild: null};
    const nodes = {
        'shelf-btn-online-search': {addEventListener: (_, handler) => {click = handler;}},
        'online-search-results': results,
        'tab-online-classics': {getAttribute: () => 'true'},
    };
    const start = source.indexOf('        // 在线找书入口按钮');
    vm.runInNewContext(source.slice(start, source.indexOf('\n    }', start)), {
        document: {getElementById: id => nodes[id]},
        openDrawer() {},
        window: {_renderOnlineClassics() {renders++; results.firstElementChild = {};}},
    });
    click();
    click();
    assert.equal(renders, 1);
});
test('追加章节不会改变当前章节保存的相对阅读位置',()=>{
 const section={offsetTop:1200,offsetHeight:1000};
 const c={state:{currentChapterIndex:1},document:{querySelector:()=>section}};vm.createContext(c);
 vm.runInContext(source.slice(source.indexOf('    function getChapterScrollAnchor('),source.indexOf('    function saveProgress(')),c);
 const viewport={scrollTop:1450,scrollHeight:2400,clientHeight:600};
 assert.equal(c.getChapterScrollAnchor(viewport).scrollRatio,.25);
 viewport.scrollHeight=6000;assert.equal(c.getChapterScrollAnchor(viewport).scrollRatio,.25);
 assert.equal(c.getChapterScrollAnchor(viewport).scrollY,250);
 assert.equal(c.getChapterScrollAnchor(viewport).scrollAnchorVersion,2);
 c.state.currentBook={chapters:[{},{}]};viewport.scrollHeight=2200;viewport.scrollTop=1600;assert.equal(c.getChapterScrollAnchor(viewport).scrollRatio,1);
});
test('朗读切换后旧回调不能跳过新段落，同一回调也不能重复推进',()=>{
 const spoken=[];
 const c={state:{tts:{active:true,paused:false,currentParaIndex:0,paragraphs:[{text:'第一段'},{text:'第二段'},{text:'第三段'}]}},
  document:{querySelectorAll:()=>[]},isTTSSupported:()=>true,updateTTSBarUI(){},stopTTS(){},showToast(){},console,
  window:{speechSynthesis:{cancel(){},speak:u=>spoken.push(u)},SpeechSynthesisUtterance:class{constructor(text){this.text=text;}}}};
 vm.createContext(c);vm.runInContext(source.slice(source.indexOf('    function speakCurrentParagraph('),source.indexOf('    function startTTS(')),c);
 c.speakCurrentParagraph();const old=spoken[0];c.state.tts.currentParaIndex=1;c.speakCurrentParagraph();const current=spoken[1];
 old.onend();old.onerror({error:'network'});assert.equal(c.state.tts.currentParaIndex,1);assert.equal(spoken.length,2);
 current.onend();assert.equal(c.state.tts.currentParaIndex,2);assert.equal(spoken.length,3);
 current.onend();assert.equal(c.state.tts.currentParaIndex,2);assert.equal(spoken.length,3);
});

test('双标签页分别增删不同书籍与同书书签时按编号合并，不互相覆盖也不复活已删项', () => {
    const sharedDisk = new Map();
    const sharedStorage = {
        getItem: key => sharedDisk.get(key) ?? null,
        setItem: (key, value) => sharedDisk.set(key, value),
    };
    const makeTab = () => {
        const notices = [];
        const ctx = {
            state: { books: {}, bookmarks: {}, highlights: {}, settings: { mode: 'flip' }, isPdfMode: false, currentPage: 1, totalPages: 3 },
            readerRecords, readerStorage: readerAccountStorage(sharedStorage, 'user-sync'),
            STORAGE_KEY_BOOKMARKS: 'bookmarks',
            document: { getElementById: () => null },
            showToast: msg => notices.push(msg),
            updateBookmarkCountBadge() {},
            updateBookmarkButtonState() {},
            renderBookmarksList() {},
            calculateReadingProgress: () => 12,
            escapeHtml: String,
            closeAllDrawers() {},
            highlightActiveToc() {},
            updateChapterNavButtons() {},
            updateFooterInfo() {},
            updateSlider() {},
            saveProgress() {},
            renderChapter() {},
            goToChapter() {},
        };
        vm.createContext(ctx);
        vm.runInContext(source.slice(source.indexOf('    function loadBookmarks('), source.indexOf('    // ===== 4.9 ')), ctx);
        return { ctx, notices };
    };

    const seed = makeTab();
    seed.ctx.readerStorage.setItem('bookmarks', JSON.stringify({
        prince: [{ id: 'bm_shared', chapterIndex: 0, page: 1, percent: 5, chapterTitle: '第一章', excerpt: '原有书签', timestamp: 1 }],
    }));

    const tab1 = makeTab();
    const tab2 = makeTab();
    tab1.ctx.loadBookmarks();
    tab2.ctx.loadBookmarks();

    // 标签页 1 在《小王子》第 2 页新增书签
    tab1.ctx.state.currentBookId = 'prince';
    tab1.ctx.state.currentBook = { chapters: [{ title: '第一章', content: ['王子正文'] }] };
    tab1.ctx.state.currentChapterIndex = 0;
    tab1.ctx.state.currentPage = 2;
    tab1.ctx.toggleBookmark();

    // 标签页 2 内存中还是旧快照：新增《百年孤独》书签，并删除原有书签 bm_shared
    tab2.ctx.state.currentBookId = 'solitude';
    tab2.ctx.state.currentBook = { chapters: [{ title: '第一章', content: ['孤独正文'] }] };
    tab2.ctx.state.currentChapterIndex = 0;
    tab2.ctx.state.currentPage = 1;
    tab2.ctx.toggleBookmark();
    tab2.ctx.state.currentBookId = 'prince';
    tab2.ctx.removeBookmark('bm_shared');

    // 重新读取持久化数据验证合并结果
    const tab3 = makeTab();
    tab3.ctx.loadBookmarks();
    assert.equal(tab3.ctx.state.bookmarks.solitude?.length, 1, '标签页 2 新增书籍的书签必须保留');
    assert.equal(tab3.ctx.state.bookmarks.prince?.length, 1, '标签页 1 新增书签必须保留且标签页 2 删除的 bm_shared 不得复活');
    assert.notEqual(tab3.ctx.state.bookmarks.prince[0].id, 'bm_shared');
});

test('连续滚动模式下同一章不同段落可分别收藏书签并按段落精准跳转', () => {
    const storage = new Map();
    const notices = [];
    const paras = [
        { offsetTop: 40, offsetHeight: 120, textContent: '第一段内容' },
        { offsetTop: 320, offsetHeight: 140, textContent: '第二段内容' },
        { offsetTop: 680, offsetHeight: 160, textContent: '第三段内容' },
    ];
    const viewport = { scrollTop: 0, scrollHeight: 1600, clientHeight: 400 };
    const section = { offsetTop: 20, offsetHeight: 1200, querySelectorAll: sel => (sel === 'p' ? paras : []) };
    const listEl = {
        _html: '',
        children: [],
        get innerHTML() { return this._html; },
        set innerHTML(val) { this._html = val; if (!val) this.children = []; },
        appendChild(node) { this.children.push(node); },
    };
    const nodes = {
        'reader-viewport': viewport,
        'scroll-chapter-0': section,
        'reader-bookmarks-list': listEl,
        'bookmark-count-badge': { textContent: '0' },
        'reader-header-chapter': { textContent: '' },
    };
    const ctx = {
        state: {
            books: {},
            bookmarks: {},
            highlights: {},
            settings: { mode: 'scroll' },
            isPdfMode: false,
            currentBookId: 'prince',
            currentChapterIndex: 0,
            currentPage: 1,
            totalPages: 1,
            currentBook: { chapters: [{ title: '第一章', content: ['第一段内容', '第二段内容', '第三段内容'] }] },
        },
        readerRecords, readerStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
        STORAGE_KEY_BOOKMARKS: 'bookmarks',
        document: {
            getElementById: id => nodes[id] ?? null,
            querySelector: sel => (sel === '.scroll-chapter-section[data-chapter-index="0"]' ? section : null),
            createElement: () => {
                const listeners = {};
                return {
                    className: '',
                    innerHTML: '',
                    addEventListener: (ev, fn) => { listeners[ev] = fn; },
                    querySelector: () => ({ addEventListener() {} }),
                    trigger: ev => listeners[ev]?.(),
                };
            },
        },
        showToast: msg => notices.push(msg),
        calculateReadingProgress: (_book, _ch, _page, _total, ratio) => Math.round((ratio || 0) * 100),
        escapeHtml: String,
        closeAllDrawers() {},
        highlightActiveToc() {},
        updateChapterNavButtons() {},
        updateFooterInfo() {},
        updateSlider() {},
        saveProgress() {},
        renderChapter() {},
        goToChapter() {},
    };
    vm.createContext(ctx);
    vm.runInContext(source.slice(source.indexOf('    function getChapterScrollAnchor('), source.indexOf('    function saveProgress(')), ctx);
    vm.runInContext(source.slice(source.indexOf('    function loadBookmarks('), source.indexOf('    // ===== 4.9 ')), ctx);

    // 1. 第一段加书签
    viewport.scrollTop = 0;
    ctx.toggleBookmark();
    assert.equal(ctx.state.bookmarks.prince.length, 1);
    assert.equal(ctx.state.bookmarks.prince[0].paragraphIndex, 0);
    assert.equal(ctx.state.bookmarks.prince[0].excerpt, '第一段内容');
    assert.equal(ctx.isCurrentPageBookmarked(), true);

    // 2. 向下滚动到第二段，状态应识别为未收藏，再点书签应新增第 2 条而非删掉第 1 条
    viewport.scrollTop = 340;
    assert.equal(ctx.isCurrentPageBookmarked(), false);
    ctx.toggleBookmark();
    assert.equal(ctx.state.bookmarks.prince.length, 2, '同一章不同滚动位置应保留两个独立书签');
    assert.deepEqual(Array.from(ctx.state.bookmarks.prince, b => b.paragraphIndex), [1, 0]);
    assert.deepEqual(Array.from(ctx.state.bookmarks.prince, b => b.excerpt), ['第二段内容', '第一段内容']);
    assert.match(listEl.children[0].innerHTML, /第 2 段/);
    assert.match(listEl.children[1].innerHTML, /第 1 段/);

    // 3. 滚远后点击两个书签，应分别精准跳转到对应段落位置
    viewport.scrollTop = 700;
    ctx.jumpToBookmark(ctx.state.bookmarks.prince[0]);
    assert.equal(viewport.scrollTop, 304);
    ctx.jumpToBookmark(ctx.state.bookmarks.prince[1]);
    assert.equal(viewport.scrollTop, 20);
});

