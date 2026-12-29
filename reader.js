/**
 * Lanmao Space — WeChat Read Style Immersive E-Reader System
 * 蓝昴空间 · 微信读书风格在线伴读器
 * 
 * 核心特性：
 * 1. 纯前端内存解析（FileReader & CSS Multi-column），0 字节上传云端，完全不消耗服务器或数据库配额。
 * 2. 微信读书同款排版美学与交互：左右分页平滑滑动、横向手势、三区点击感应、自适应列高。
 * 3. 基础个性化设置：四色主题（羊皮纸/护眼绿/纯白/极夜黑）、无级字号缩放（A-/A+）、三大字体、翻页/连续滚动切换。
 * 4. 内置经典伴读名著（《小王子》、《百年孤独》、《心流与学术生产力指南》）与本地书籍秒级导入（TXT/MD；EPUB 会提示暂不支持）。
 * 5. 沉浸伴读伴侣：自托管自然录音及柔和木鱼与 25 分钟学术专注番茄钟。
 */

(function () {
    'use strict';

    // ===== 1. 内置伴读著作典藏 (零网络请求，无额度消耗) =====
    const BUILTIN_BOOKS = (window.ReaderBooks && window.ReaderBooks.BUILTIN_BOOKS) || {};

    // ===== 2. 状态管理 =====
    const state = {
        books: Object.assign({}, BUILTIN_BOOKS),
        currentBookId: 'prince',
        currentBook: BUILTIN_BOOKS.prince,
        currentChapterIndex: 0,
        currentPage: 1,
        curlSyncedChapterIndex: -1,
        totalPages: 1,
        menuVisible: false,
        activeView: 'bookshelf',
        openPageFlipInstance: null,
        pdfFlipInstance: null,
        isPdfMode: false,
        dbLoaded: false,
        bookmarks: {},
        highlights: {},
        highlightMode: false,
        activeTocTab: 'toc', // 'toc' | 'bookmarks' | 'highlights' | 'search'
        searchSession: null, // { query: string, matches: Array, currentMatchIdx: number, origin: Object }
        shelfViewMode: 'grid', // 'grid' | 'list' | 'shelf'
        shelfSortBy: 'recent', // 'recent' | 'progress' | 'date' | 'title'
        tts: {
            active: false,
            paused: false,
            currentParaIndex: 0,
            rate: 1.0,
            paragraphs: [],
            utterance: null,
            sleepTimer: {
                mode: null,
                remainingSeconds: 0,
                intervalId: null
            }
        },
        scrollState: {
            minLoadedChapter: 0,
            maxLoadedChapter: 0,
            isAppending: false,
            isPrepending: false
        },
        settings: {
            theme: 'parchment', // parchment | green | white | dark
            fontSize: 18,        // 14 ~ 28
            lineHeight: 1.8,     // 1.5 | 1.8 | 2.1
            paraSpacing: '1.0em',// 0.6em | 1.0em | 1.4em
            pageWidth: '840px',  // 680px | 840px | 1020px
            fontFamily: 'system',// system | serif | kaiti
            mode: 'flip',        // flip | scroll
            animMode: 'slide',    // curl | slide | cover | scroll
            soundEnabled: true,   // 拟真纸张沙沙声
            volumeKeyEnabled: false // 手机硬件音量键翻页（默认关闭，需用户主动开启）
        }
    };

    // 存储键名
    const STORAGE_KEY_SETTINGS = 'lanmao_reader_settings_v1';
    const STORAGE_KEY_PROGRESS = 'lanmao_reader_progress_v1';
    const STORAGE_KEY_BOOK_PROGRESS = 'lanmao_reader_book_progress_v2';
    const STORAGE_KEY_CUSTOM_BOOKS = 'lanmao_reader_custom_books_v1';
    const STORAGE_KEY_BOOKMARKS = 'lanmao_reader_bookmarks_v1';
    const STORAGE_KEY_HIGHLIGHTS = 'lanmao_reader_highlights_v1';
    const STORAGE_KEY_SHELF_VIEW = 'lanmao_shelf_view_v1';
    const STORAGE_KEY_SHELF_SORT = 'lanmao_shelf_sort_v1';
    const STORAGE_KEY_BOOK_SOUNDS = 'lanmao_reader_book_sound_v1';
    const LEGACY_DB_NAME = 'lanmao_reader_db_v1';
    const LEGACY_OWNER_KEY = 'lanmao_reader_legacy_backup_owner';
    let readerStorage;
    let readerRecords;
    let calculateReadingProgress;
    let readerDatabaseName;
    let readerUserId;
    let readerSessionActive = false;

    const MORANDI_COVER_THEMES = [
        'morandi-pine',
        'morandi-indigo',
        'morandi-crimson',
        'morandi-amber',
        'morandi-slate',
        'morandi-violet',
        'morandi-sand',
        'morandi-ink'
    ];

    function getCoverThemeByTitle(title) {
        if (!title) return MORANDI_COVER_THEMES[0];
        let hash = 0;
        for (let i = 0; i < title.length; i++) {
            hash = (hash << 5) - hash + title.charCodeAt(i);
            hash |= 0;
        }
        const index = Math.abs(hash) % MORANDI_COVER_THEMES.length;
        return MORANDI_COVER_THEMES[index];
    }

    function formatTimeAgo(ts) {
        if (!ts) return '未读';
        const now = Date.now();
        const diff = Math.max(0, now - ts);
        const min = Math.floor(diff / 60000);
        if (min < 5) return '刚刚阅读';
        if (min < 60) return `${min} 分钟前`;
        const hr = Math.floor(min / 60);
        if (hr < 24) return `${hr} 小时前`;
        const day = Math.floor(hr / 24);
        if (day === 1) return '昨天';
        if (day < 30) return `${day} 天前`;
        const d = new Date(ts);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    let dbInstance = null;
    let bookDb = null;
    let hydrateStubBookFn = null;
    let readerWorkerClient = null;
    let searchRequestSeq = 0;

    async function getReaderWorkerClient() {
        if (readerWorkerClient) return readerWorkerClient;
        const {createReaderWorkerClient} = await import('/lib/reader-worker-client.mjs?v=20261217b');
        if (!readerSessionActive) throw new Error('阅读会话已结束');
        if (!readerWorkerClient) readerWorkerClient = createReaderWorkerClient();
        return readerWorkerClient;
    }

    // ===== 3. 工具函数 =====
    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function showToast(message, duration = 2200) {
        const toast = document.getElementById('reader-toast');
        if (!toast) return;
        toast.classList.remove('has-action');
        if (toast._hideTimer) clearTimeout(toast._hideTimer);
        toast.textContent = message;
        toast.hidden = false;
        requestAnimationFrame(() => {
            toast.classList.add('visible');
        });
        if (toast._timer) clearTimeout(toast._timer);
        toast._timer = setTimeout(() => {
            toast.classList.remove('visible');
            toast._hideTimer = setTimeout(() => {
                toast.hidden = true;
            }, 250);
        }, duration);
    }

    function notifyReaderBookContext(view = state.activeView) {
        const activeView = view === 'reader' ? 'reader' : 'bookshelf';
        const book = activeView === 'reader' ? (state.books?.[state.currentBookId] || state.currentBook) : null;
        const detail = {
            view: activeView,
            bookId: activeView === 'reader' ? (state.currentBookId || '') : '',
            title: activeView === 'reader' ? (book?.title || state.currentBook?.title || '') : '',
            userId: readerUserId || '',
        };
        window.__lanmaoReaderBook = detail;
        try {
            window.dispatchEvent(new CustomEvent('lanmao-reader-book-changed', {detail}));
        } catch {}
    }

    // ===== 4. 本地设置与进度存取 =====
    function loadSavedSettings() {
        try {
            const raw = readerStorage.getItem(STORAGE_KEY_SETTINGS);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    Object.assign(state.settings, readerRecords.readerLayout(parsed).layout);
                    if (typeof parsed.soundEnabled === 'boolean') {
                        state.settings.soundEnabled = parsed.soundEnabled;
                    }
                    if (typeof parsed.volumeKeyEnabled === 'boolean') {
                        state.settings.volumeKeyEnabled = parsed.volumeKeyEnabled;
                    }
                }
            }
        } catch (_) {}

        try {
            const savedView = readerStorage.getItem(STORAGE_KEY_SHELF_VIEW);
            if (['grid', 'list', 'shelf'].includes(savedView)) {
                state.shelfViewMode = savedView;
            }
            const savedSort = readerStorage.getItem(STORAGE_KEY_SHELF_SORT);
            if (['recent', 'progress', 'date', 'title'].includes(savedSort)) {
                state.shelfSortBy = savedSort;
            }
        } catch (_) {}
    }

    function saveSettings() {
        try {
            readerStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(state.settings));
            return true;
        } catch (_) {
            return false;
        }
    }

    const pendingProgress = new Map();
    let progressWarning = false;
    function readProgress() {
        return readerRecords.readProgress(readerStorage, STORAGE_KEY_PROGRESS, STORAGE_KEY_BOOK_PROGRESS, pendingProgress);
    }

    function loadSavedProgress() {
        return readProgress().last;
    }

    function loadBookProgress(bookId, positions = readProgress().byBook) {
        return positions[bookId] || null;
    }

    function getChapterScrollAnchor(viewport) {
        if (!viewport) return {scrollY:0, scrollRatio:0, scrollAnchorVersion:1};
        const section = document.querySelector('.scroll-chapter-section[data-chapter-index="' + state.currentChapterIndex + '"]');
        if (section) {
            const offset = Math.max(0, Math.min(section.offsetHeight, viewport.scrollTop - section.offsetTop));
            const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
            const atBookEnd = state.currentBook?.chapters && state.currentChapterIndex === state.currentBook.chapters.length - 1 && maxScroll > 0 && viewport.scrollTop >= maxScroll - 2;
            return {scrollY:offset, scrollRatio:atBookEnd ? 1 : (section.offsetHeight > 0 ? offset / section.offsetHeight : 0), scrollAnchorVersion:2};
        }
        const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        return {scrollY:viewport.scrollTop, scrollRatio:max > 0 ? viewport.scrollTop/max : 0, scrollAnchorVersion:1};
    }

    function saveProgress() {
        if (!readerSessionActive || state.activeView !== 'reader' || state.chapterLayout || state.pdfRenderPending) return;
        let saved = false;
        try {
            const viewport = document.getElementById('reader-viewport');
            let scrollY = 0;
            let scrollRatio = 0;
            let scrollAnchorVersion = 1;
            if (!state.isPdfMode && state.settings.mode === 'scroll' && viewport) {
                const anchor = getChapterScrollAnchor(viewport);
                scrollY = anchor.scrollY; scrollRatio = anchor.scrollRatio; scrollAnchorVersion = anchor.scrollAnchorVersion;
            }

            const data = {
                bookId: state.currentBookId,
                chapterIndex: state.currentChapterIndex,
                page: state.currentPage,
                totalPages: state.totalPages,
                scrollY: scrollY,
                scrollRatio: scrollRatio,
                scrollAnchorVersion: scrollAnchorVersion,
                mode: state.isPdfMode ? 'flip' : state.settings.mode,
                hasRead: true,
                timestamp: Date.now()
            };
            saved = readerRecords.saveReadingPosition(readerStorage, STORAGE_KEY_PROGRESS, STORAGE_KEY_BOOK_PROGRESS, pendingProgress, data);
        } catch (_) {}
        if (!saved && !progressWarning) showToast('阅读进度未能完整保存，请检查本机存储，离开前先导出备份。', 6000);
        progressWarning = !saved;
    }

    // ===== 4. 本地书籍离线持久化 (IndexedDB + LocalStorage 镜像兜底) =====
    function isGutenbergArchive(book) {
        return book?.id?.startsWith('gb_') && book.chapters?.length === 1 &&
            book.chapters[0]?.title === '前言与原著文献说明';
    }

    function labelShelfEdition(book) {
        if (book.id.startsWith('curated_')) {
            const title = book.title.endsWith('（节选）') ? book.title : book.title + '（节选）';
            return {...book, title, tag: '名著节选'};
        }
        if (book.id.startsWith('ol_') || isGutenbergArchive(book)) {
            const title = book.title.endsWith('（书目）') ? book.title : book.title + '（书目）';
            return {...book, title, tag: '书目 · 无正文'};
        }
        return book;
    }

    function readOldBookMirror() {
        const raw = readerStorage.getItem(STORAGE_KEY_CUSTOM_BOOKS);
        const rows = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(rows)) throw new Error('书架旧副本暂时无法读取。');
        return rows;
    }

    function removeBookMirror(bookId, expected = null) {
        const old = readOldBookMirror();
        const remaining = old.filter(book => book?.id !== bookId ||
            (expected && JSON.stringify(book) !== JSON.stringify(expected)));
        if (remaining.length === old.length) return;
        if (remaining.length) readerStorage.setItem(STORAGE_KEY_CUSTOM_BOOKS, JSON.stringify(remaining));
        else readerStorage.removeItem(STORAGE_KEY_CUSTOM_BOOKS);
    }

    function initCustomBooksStorage(callback) {
        const valid = book => typeof book?.id === 'string' && book.id && typeof book.title === 'string' &&
            !Object.hasOwn(Object.prototype, book.id) && !Object.hasOwn(BUILTIN_BOOKS, book.id);
        const finish = (metas, readable) => {
            if (!readerSessionActive) return;
            let hasNew = false;
            for (const meta of metas || []) {
                if (!valid(meta) || Object.hasOwn(state.books, meta.id)) continue;
                const stub = hydrateStubBookFn(meta);
                if (stub) {
                    state.books[meta.id] = labelShelfEdition(stub);
                    hasNew = true;
                }
            }
            // 新版以 IndexedDB 为准。旧副本只补缺，读库失败绝不反向覆盖。
            try {
                for (const book of readOldBookMirror()) {
                    if (!valid(book) || !Array.isArray(book.chapters) || Object.hasOwn(state.books, book.id)) continue;
                    if (book.format === 'pdf' && !book.pdfData?.byteLength) continue;
                    const item = labelShelfEdition(book);
                    state.books[item.id] = item;
                    hasNew = true;
                    if (readable) {
                        bookDb.saveBook(item, {ifMissing: true}).then(saved => {
                            if (saved && readerSessionActive) removeBookMirror(item.id, book);
                        }).catch(() => {});
                    }
                }
            } catch { showToast('旧书架副本未能读取，原数据已保留。'); }
            state.dbLoaded = true;
            if (typeof callback === 'function') callback(hasNew);
            // 同步镜像随初始视图绘制。异步读库后若已直达正文，等返回书架再刷新。
            if (bookDb && hasNew && state.activeView === 'bookshelf') refreshBookshelf();
        };
        if (!bookDb) {
            finish([], false);
            return;
        }
        bookDb.listBookMeta().then(metas => {
            if (bookDb.migrationIncomplete) showToast('部分旧书尚未迁移，已保留原文件。请检查本机存储后刷新。', 5000);
            finish(metas, true);
        }, () => {
            if (readerSessionActive) showToast('未能读取本机书架，请关闭其他旧版阅读页后刷新。原数据已保留。', 5000);
            finish([], false);
        });
    }

    const storedTextBooks = new WeakSet();

    function unloadStoredBook(book) {
        // 只在整本书已成功提交且退出阅读后换成目录，保留临时阅读和内置书的原文。
        if (!storedTextBooks.has(book) || (state.activeView === 'reader' && state.currentBook === book)) return;
        storedTextBooks.delete(book);
        book.chapters = book.chapters.map(({title, page}) => ({title, page, _lazy: true}));
        book._lazyBody = true;
    }

    function saveCustomBook(book, callback) {
        state.books[book.id] = book;

        // 正常路径只写 IndexedDB。同步 JSON 镜像仅保留给没有新版存储的旧环境。
        if (typeof bookDb !== 'undefined' && bookDb) {
            bookDb.saveBook(book).then(ok => {
                if (ok && book.format !== 'pdf' && typeof bookDb.loadChapter === 'function') {
                    storedTextBooks.add(book);
                    unloadStoredBook(book);
                }
                if (ok && book.format === 'pdf' && book.pdfData?.byteLength && typeof bookDb.loadPdfData === 'function') {
                    book._lazyPdf = true;
                    // 已持久化的文档仅保留打开时需要的对象 URL，临时阅读的原件仍留在内存。
                    if (book._blobUrl || state.currentBook !== book || state.activeView !== 'reader') book.pdfData = null;
                }
                if (ok && readerSessionActive) {
                    try { removeBookMirror(book.id); } catch {}
                }
                callback?.(Boolean(ok));
            }, () => callback?.(false));
            return;
        }
        let mirrorOk = false;
        // PDF 正文必须写入 IndexedDB。只保存书名会留下刷新后无法打开的书目。
        if (book.format !== 'pdf') {
            try {
                const raw = readerStorage.getItem(STORAGE_KEY_CUSTOM_BOOKS);
                let list = raw ? JSON.parse(raw) : [];
                if (!Array.isArray(list)) list = [];
                list = list.filter(b => b.id !== book.id);
                list.push(book);
                const serialized = JSON.stringify(list);
                if (serialized.length < 2 * 1024 * 1024) {
                    readerStorage.setItem(STORAGE_KEY_CUSTOM_BOOKS, serialized);
                    mirrorOk = true;
                }
            } catch (err) {
                console.warn('localStorage custom books mirror failed:', err);
            }
        }

        // 2. 写入 IndexedDB (大文件持久化主通道，严格遵循事务生命周期与单次回调保护)
        let called = false;
        const done = (ok) => {
            if (!called) {
                called = true;
                if (typeof callback === 'function') callback(ok);
            }
        };

        const executePut = (db) => {
            try {
                const tx = db.transaction('custom_books', 'readwrite');
                const store = tx.objectStore('custom_books');
                const req = store.put(book);
                req.onerror = (e) => {
                    console.warn('IndexedDB put error:', req.error || e);
                };
                tx.oncomplete = () => {
                    done(true);
                };
                tx.onabort = () => {
                    console.warn('IndexedDB transaction aborted');
                    done(mirrorOk);
                };
                tx.onerror = () => {
                    console.warn('IndexedDB transaction error:', tx.error);
                    done(mirrorOk);
                };
            } catch (err) {
                console.warn('IndexedDB transaction failed:', err);
                done(mirrorOk);
            }
        };

        if (dbInstance) {
            executePut(dbInstance);
        } else if (window.indexedDB) {
            try {
                const openReq = window.indexedDB.open(readerDatabaseName, 1);
                openReq.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains('custom_books')) {
                        db.createObjectStore('custom_books', { keyPath: 'id' });
                    }
                };
                openReq.onsuccess = (e) => {
                    dbInstance = e.target.result;
                    executePut(dbInstance);
                };
                openReq.onerror = openReq.onblocked = () => {
                    done(mirrorOk);
                };
            } catch (_) {
                done(mirrorOk);
            }
        } else {
            done(mirrorOk);
        }
    }

    function saveOnlineBook(book) {
        const previous = state.books[book.id];
        return new Promise(resolve => {
            saveCustomBook(book, saved => {
                if (!saved && state.books[book.id] === book) {
                    if (previous) state.books[book.id] = previous;
                    else delete state.books[book.id];
                }
                resolve(saved);
            });
        });
    }

    function confirmDeleteCustomBook(bookId) {
        const book = state.books[bookId];
        const title = (book && book.title) || '此本地书籍';
        const ok = window.confirm(`确定要从书架移除《${title}》吗？\n\n已导入的本地离线文件、阅读进度以及该书的所有书签和划线笔记将被彻底删除，此操作无法撤销。`);
        if (!ok) return false;
        deleteCustomBook(bookId);
        return true;
    }

    async function deleteCustomBook(bookId) {
        const book = state.books[bookId];
        if (!readerSessionActive || !book || Object.hasOwn(BUILTIN_BOOKS, bookId)) return;
        const title = book.title || '';
        try {
            if (bookDb) {
                if (!await bookDb.deleteBook(bookId)) throw new Error('Delete failed');
            } else if (dbInstance) {
                await new Promise((resolve, reject) => {
                    const tx = dbInstance.transaction('custom_books', 'readwrite');
                    tx.oncomplete = resolve;
                    tx.onabort = tx.onerror = reject;
                    tx.objectStore('custom_books').delete(bookId);
                });
            } else if (window.indexedDB) {
                throw new Error('Database unavailable');
            }
            if (!readerSessionActive || state.books[bookId] !== book) return;
            removeBookMirror(bookId);
        } catch {
            showToast('移除未完成，进度、书签和划线仍保留。请检查本机存储后重试。', 4600);
            return;
        }
        delete state.books[bookId];

        // 3. 从进度记录中移除
        pendingProgress.delete(bookId);
        try {
            const rawProg = readerStorage.getItem(STORAGE_KEY_BOOK_PROGRESS);
            if (rawProg) {
                const map = JSON.parse(rawProg);
                delete map[bookId];
                readerStorage.setItem(STORAGE_KEY_BOOK_PROGRESS, JSON.stringify(map));
            }
        } catch (_) {}

        try {
            if (readerRecords.readMap(readerStorage, STORAGE_KEY_PROGRESS).bookId === bookId) {
                readerStorage.removeItem(STORAGE_KEY_PROGRESS);
            }
        } catch {}
        if (typeof STORAGE_KEY_BOOK_SOUNDS === 'string') {
            try {
                const rawBookSounds = readerStorage.getItem(STORAGE_KEY_BOOK_SOUNDS);
                if (rawBookSounds) {
                    const parsedBookSounds = JSON.parse(rawBookSounds);
                    if (parsedBookSounds && typeof parsedBookSounds === 'object' && !Array.isArray(parsedBookSounds) && Object.hasOwn(parsedBookSounds, bookId)) {
                        delete parsedBookSounds[bookId];
                        readerStorage.setItem(STORAGE_KEY_BOOK_SOUNDS, JSON.stringify(parsedBookSounds));
                    }
                }
            } catch {}
        }

        // 4. 级联清理该书的珍藏书签与划线笔记
        const bookmarksSaved = saveBookmarks({deleteBookId:bookId});
        const highlightsSaved = await saveHighlights({kind:'deleteBook', bookId});
        if (!readerSessionActive) return;

        // 5. 若删除的书恰好是当前活跃书籍，重置为默认书《小王子》并清理路由参数
        if (state.currentBookId === bookId) {
            state.currentBookId = 'prince';
            state.currentBook = state.books.prince || BUILTIN_BOOKS.prince;
            state.currentChapterIndex = 0;
            state.currentPage = 1;

            try {
                const url = new URL(window.location.href);
                if (url.searchParams.get('book') === bookId) {
                    url.searchParams.delete('book');
                    url.searchParams.delete('chapter');
                    url.searchParams.delete('page');
                    window.history.replaceState({ view: 'bookshelf' }, '', url.toString());
                }
            } catch (_) {}

            if (state.activeView === 'reader') {
                switchView('bookshelf', null, null, null, false);
            }
        }

        refreshBookshelf();
        const removed = title ? `已从书架移除《${title}》` : '已从本机移除该书';
        showToast(bookmarksSaved && highlightsSaved ? removed : removed + '，部分书签或划线未能清理，请检查本机存储。');
    }

    // ===== 4.8 珍藏书签管理引擎 =====
    function loadBookmarks() {
        try {
            state.bookmarks = readerRecords.readAnnotations(readerStorage, STORAGE_KEY_BOOKMARKS, false,
                () => showToast('部分书签格式异常，已保留原文。请先导出备份。', 6000));
        } catch {
            showToast('本机书签暂时无法读取，原记录已保留。', 5000);
            return;
        }
        const synced = getSyncedBookmarkIds();
        synced.clear();
        for (const list of Object.values(state.bookmarks)) {
            if (!Array.isArray(list)) continue;
            for (const bm of list) {
                if (bm && typeof bm.id === 'string') synced.add(bm.id);
            }
        }
    }

    function saveBookmarks(change = null) {
        let diskMap;
        try {
            diskMap = readerRecords.readAnnotations(readerStorage, STORAGE_KEY_BOOKMARKS);
        } catch { return false; }

        const synced = getSyncedBookmarkIds();
        const memMap = state.bookmarks && typeof state.bookmarks === 'object' && !Array.isArray(state.bookmarks)
            ? state.bookmarks
            : {};
        const deleteBookId = change && typeof change.deleteBookId === 'string' ? change.deleteBookId : null;
        const changeBookId = change && typeof change.bookId === 'string' ? change.bookId : null;
        const removeId = change && typeof change.removeId === 'string' ? change.removeId : null;
        const addId = change && change.add && typeof change.add.id === 'string' ? change.add.id : null;

        const mergedMap = {};
        const allBookIds = new Set([...Object.keys(diskMap), ...Object.keys(memMap)]);
        for (const bookId of allBookIds) {
            if (!bookId || Object.hasOwn(Object.prototype, bookId) || bookId === deleteBookId) continue;
            const diskList = Array.isArray(diskMap[bookId]) ? diskMap[bookId] : [];
            const memList = Array.isArray(memMap[bookId]) ? memMap[bookId] : [];
            const diskIds = new Set(diskList.map(bm => bm && typeof bm.id === 'string' ? bm.id : null).filter(Boolean));
            const bookRemoveId = (!changeBookId || changeBookId === bookId) ? removeId : null;
            const seen = new Set();
            const mergedList = [];

            for (const bm of memList) {
                if (!bm || typeof bm !== 'object' || typeof bm.id !== 'string') continue;
                if (bm.id === bookRemoveId || seen.has(bm.id)) continue;
                // 只保留仍在磁盘上或本标签页新增的书签；已在其他标签页删除且曾同步过的条目不再复活。
                const keepLocal = diskIds.has(bm.id) || !synced.has(bm.id) || bm.id === addId;
                if (!keepLocal) continue;
                seen.add(bm.id);
                mergedList.push(bm);
            }
            for (const bm of diskList) {
                if (!bm || typeof bm !== 'object' || typeof bm.id !== 'string') continue;
                if (bm.id === bookRemoveId || seen.has(bm.id)) continue;
                seen.add(bm.id);
                mergedList.push(bm);
            }
            if (mergedList.length > 0 || bookId === state.currentBookId) {
                mergedMap[bookId] = mergedList;
            }
        }

        let saved = true;
        try {
            readerStorage.setItem(STORAGE_KEY_BOOKMARKS, JSON.stringify(mergedMap));
            state.bookmarks = mergedMap;
            synced.clear();
            for (const list of Object.values(mergedMap)) {
                if (!Array.isArray(list)) continue;
                for (const bm of list) {
                    if (bm && typeof bm.id === 'string') synced.add(bm.id);
                }
            }
        } catch (_) {
            saved = false;
        }
        updateBookmarkCountBadge();
        updateBookmarkButtonState();
        return saved;
    }

    function getSyncedBookmarkIds() {
        if (!(state._syncedBookmarkIds instanceof Set)) {
            Object.defineProperty(state, '_syncedBookmarkIds', {
                value: new Set(),
                writable: true,
                enumerable: false,
                configurable: true,
            });
        }
        return state._syncedBookmarkIds;
    }

    function getBookBookmarks(bookId) {
        bookId = bookId || state.currentBookId || 'prince';
        if (!state.bookmarks[bookId]) state.bookmarks[bookId] = [];
        return state.bookmarks[bookId];
    }

    function getScrollBookmarkAnchor(chapterIndex, includeText = true) {
        const viewport = document.getElementById?.('reader-viewport');
        const section = document.getElementById?.('scroll-chapter-' + chapterIndex);
        const paras = section?.querySelectorAll ? section.querySelectorAll('p') : [];
        if (!viewport || !paras || !paras.length) {
            return { paragraphIndex: 0, paragraphText: '' };
        }
        const sectionTop = typeof section.offsetTop === 'number' ? section.offsetTop : 0;
        if (viewport.scrollTop <= sectionTop + 8) {
            return {
                paragraphIndex: 0,
                paragraphText: includeText ? String(paras[0]?.textContent || '').replace(/\s+/g, ' ').trim() : ''
            };
        }
        let hit = -1;
        const triggerTop = viewport.scrollTop + 16;
        const canBinarySearch = paras.length > 16 &&
            typeof paras[0].offsetHeight === 'number' && paras[0].offsetHeight > 0 &&
            typeof paras[paras.length - 1].offsetHeight === 'number' && paras[paras.length - 1].offsetHeight > 0;
        let usedBinary = false;
        if (canBinarySearch) {
            let lo = 0;
            let hi = paras.length - 1;
            usedBinary = true;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                const h = paras[mid].offsetHeight;
                if (typeof h !== 'number' || h <= 0) {
                    usedBinary = false;
                    hit = -1;
                    break;
                }
                if (paras[mid].offsetTop + h > triggerTop) {
                    hit = mid;
                    hi = mid - 1;
                } else {
                    lo = mid + 1;
                }
            }
        }
        if (!usedBinary) {
            for (let i = 0; i < paras.length; i++) {
                const top = typeof paras[i].offsetTop === 'number' ? paras[i].offsetTop : 0;
                const height = typeof paras[i].offsetHeight === 'number' ? paras[i].offsetHeight : 0;
                if (height > 0) {
                    if (top + height > triggerTop) {
                        hit = i;
                        break;
                    }
                } else if (top <= viewport.scrollTop + 24) {
                    hit = i;
                }
            }
        }
        const paragraphIndex = hit >= 0 ? hit : Math.max(0, paras.length - 1);
        return {
            paragraphIndex,
            paragraphText: includeText ? String(paras[paragraphIndex]?.textContent || '').replace(/\s+/g, ' ').trim() : ''
        };
    }

    function isCurrentPageBookmarked() {
        const list = getBookBookmarks(state.currentBookId);
        if (!list.some(b => b.chapterIndex === state.currentChapterIndex)) return false;
        if (state.settings?.mode === 'scroll' && !state.isPdfMode) {
            const { paragraphIndex } = getScrollBookmarkAnchor(state.currentChapterIndex, false);
            return list.some(b =>
                b.chapterIndex === state.currentChapterIndex &&
                (Number.isInteger(b.paragraphIndex)
                    ? b.paragraphIndex === paragraphIndex
                    : (b.page === 1 && paragraphIndex === 0))
            );
        }
        return list.some(b => b.chapterIndex === state.currentChapterIndex && b.page === state.currentPage);
    }

    function toggleBookmark() {
        if (state.pdfRenderPending || state.chapterLayout) return;
        const bookId = state.currentBookId;
        const list = getBookBookmarks(bookId);
        const isScroll = state.settings?.mode === 'scroll' && !state.isPdfMode;
        const anchor = isScroll ? getScrollBookmarkAnchor(state.currentChapterIndex) : null;
        const existingIdx = list.findIndex(b => {
            if (b.chapterIndex !== state.currentChapterIndex) return false;
            if (isScroll) {
                return Number.isInteger(b.paragraphIndex)
                    ? b.paragraphIndex === anchor.paragraphIndex
                    : (b.page === 1 && anchor.paragraphIndex === 0);
            }
            return b.page === state.currentPage;
        });

        if (existingIdx >= 0) {
            const [removed] = list.splice(existingIdx, 1);
            if (!saveBookmarks({ bookId, removeId: removed.id })) {
                list.splice(existingIdx, 0, removed);
                updateBookmarkCountBadge();
                updateBookmarkButtonState();
                showToast('书签未能移除，请检查本机存储后重试。');
                return;
            }
            renderBookmarksList();
            showToast(isScroll ? '已移除当前位置书签' : '已移除当前页书签');
        } else {
            let excerpt = anchor?.paragraphText ? anchor.paragraphText.slice(0, 70) : '';
            const content = document.getElementById('reader-content');
            if (!excerpt && !state.isPdfMode && content) {
                const text = content.textContent || '';
                excerpt = text.replace(/\s+/g, ' ').trim().slice(0, 70);
            }
            if (!excerpt && !state.isPdfMode && state.currentBook?.chapters?.[state.currentChapterIndex]) {
                const ch = state.currentBook.chapters[state.currentChapterIndex];
                const raw = Array.isArray(ch.content)
                    ? (ch.content[isScroll ? anchor.paragraphIndex : 0] || ch.content[0])
                    : (typeof ch.content === 'string' ? ch.content.slice(0, 70) : '');
                excerpt = (raw || '').replace(/\s+/g, ' ').trim().slice(0, 70);
            }

            const chapterTitle = state.isPdfMode ? `第 ${state.currentPage} 页` :
                (state.currentBook?.chapters?.[state.currentChapterIndex]?.title || `第 ${state.currentChapterIndex + 1} 章`);
            const vp = document.getElementById('reader-viewport');
            let scrollRatio = 0;
            if (isScroll && vp) {
                if (typeof getChapterScrollAnchor === 'function') {
                    scrollRatio = getChapterScrollAnchor(vp).scrollRatio;
                } else {
                    const totalScroll = vp.scrollHeight - vp.clientHeight;
                    scrollRatio = totalScroll > 0 ? (vp.scrollTop / totalScroll) : 0;
                }
            }
            const pct = calculateReadingProgress(state.currentBook, state.currentChapterIndex, state.currentPage, state.totalPages, scrollRatio, isScroll);

            const newBookmark = {
                id: 'bm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                chapterIndex: state.currentChapterIndex,
                page: state.currentPage,
                percent: pct,
                chapterTitle: chapterTitle,
                excerpt: excerpt || '无摘要内容',
                timestamp: Date.now()
            };
            if (isScroll) {
                newBookmark.paragraphIndex = anchor.paragraphIndex;
                newBookmark.scrollRatio = scrollRatio;
            }
            list.unshift(newBookmark);
            if (!saveBookmarks({ bookId, add: newBookmark })) {
                list.shift();
                updateBookmarkCountBadge();
                updateBookmarkButtonState();
                showToast('书签未能保存，请检查本机存储后重试。');
                return;
            }
            renderBookmarksList();
            showToast('🔖 已添加书签');
        }
    }

    function removeBookmark(bookmarkId) {
        const bookId = state.currentBookId;
        const list = getBookBookmarks(bookId);
        const idx = list.findIndex(b => b.id === bookmarkId);
        if (idx >= 0) {
            const [removed] = list.splice(idx, 1);
            if (!saveBookmarks({ bookId, removeId: removed.id })) {
                list.splice(idx, 0, removed);
                updateBookmarkCountBadge();
                updateBookmarkButtonState();
                showToast('书签未能移除，请检查本机存储后重试。');
                return;
            }
            renderBookmarksList();
            showToast('书签已移除');
        }
    }

    function updateBookmarkButtonState() {
        const btn = document.getElementById('reader-btn-bookmark');
        if (!btn) return;
        const bookmarked = isCurrentPageBookmarked();
        btn.classList.toggle('bookmarked', bookmarked);
        if (btn.getAttribute('aria-pressed') !== String(bookmarked)) btn.setAttribute('aria-pressed', String(bookmarked));
        const title = bookmarked ? '当前页已添加书签 (点击移除)' : '收藏当前页书签';
        if (btn.title !== title) btn.title = title;
    }

    function updateBookmarkCountBadge() {
        const badge = document.getElementById('bookmark-count-badge');
        if (!badge) return;
        const list = getBookBookmarks(state.currentBookId);
        badge.textContent = String(list.length);
    }

    function scrollViewportToBookmark(bm) {
        const viewport = document.getElementById('reader-viewport');
        const section = document.getElementById('scroll-chapter-' + bm.chapterIndex);
        if (!viewport || !section) return false;
        const sectionTop = typeof section.offsetTop === 'number' ? section.offsetTop : 0;
        const paras = section.querySelectorAll ? section.querySelectorAll('p') : [];
        if (Number.isInteger(bm.paragraphIndex) && paras && paras[bm.paragraphIndex]) {
            if (bm.paragraphIndex === 0) {
                viewport.scrollTop = sectionTop <= 16 ? 0 : sectionTop;
            } else {
                const paraTop = typeof paras[bm.paragraphIndex].offsetTop === 'number' ? paras[bm.paragraphIndex].offsetTop : sectionTop;
                viewport.scrollTop = paraTop >= 16 ? paraTop - 16 : paraTop;
            }
            return true;
        }
        if (typeof bm.scrollRatio === 'number' && Number.isFinite(bm.scrollRatio)) {
            const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
            const target = sectionTop + Math.round((section.offsetHeight || maxScroll) * Math.max(0, Math.min(1, bm.scrollRatio)));
            viewport.scrollTop = Math.min(maxScroll, Math.max(0, target));
            return true;
        }
        viewport.scrollTop = sectionTop <= 16 ? 0 : sectionTop;
        return true;
    }

    function jumpToBookmark(bm) {
        if (!bm || !state.currentBook) return;
        if (state.settings.mode === 'scroll' && !state.isPdfMode) {
            const section = document.getElementById('scroll-chapter-' + bm.chapterIndex);
            if (section) {
                state.currentChapterIndex = bm.chapterIndex;
                const headerChapter = document.getElementById('reader-header-chapter');
                if (headerChapter && state.currentBook.chapters?.[bm.chapterIndex]) {
                    headerChapter.textContent = state.currentBook.chapters[bm.chapterIndex].title;
                }
                scrollViewportToBookmark(bm);
                highlightActiveToc();
                updateChapterNavButtons();
                updateFooterInfo();
                updateSlider();
                saveProgress();
                return;
            }
            renderChapter(bm.chapterIndex, { bookmark: bm });
            return;
        }
        if (Number.isInteger(bm.paragraphIndex) && bm.paragraphIndex > 0 && (!bm.page || bm.page === 1) && !state.isPdfMode) {
            renderChapter(bm.chapterIndex, { bookmark: bm });
            return;
        }
        goToChapter(bm.chapterIndex, bm.page || 1);
    }

    function renderBookmarksList() {
        const listEl = document.getElementById('reader-bookmarks-list');
        if (!listEl) return;
        const list = getBookBookmarks(state.currentBookId);
        listEl.innerHTML = '';

        if (list.length === 0) {
            listEl.innerHTML = `
                <div class="bookmark-empty">
                    <span class="bookmark-empty-icon" aria-hidden="true">🔖</span>
                    <p>本书暂无珍藏书签</p>
                    <small>阅读时点击顶部控制栏的 🔖 图标即可记录当前位置</small>
                </div>
            `;
            return;
        }

        list.forEach(bm => {
            const card = document.createElement('div');
            card.className = 'bookmark-card';
            const isScrollBm = Number.isInteger(bm.paragraphIndex) && (state.settings?.mode === 'scroll' || !bm.page || bm.page === 1);
            const metaText = isScrollBm ? `第 ${bm.paragraphIndex + 1} 段 · ${bm.percent}%` : `第 ${bm.page} 页 · ${bm.percent}%`;
            card.innerHTML = `
                <div class="bookmark-info">
                    <div class="bookmark-header">
                        <span class="bookmark-chapter">${escapeHtml(bm.chapterTitle)}</span>
                        <span class="bookmark-meta">${metaText}</span>
                    </div>
                    <p class="bookmark-excerpt">${escapeHtml(bm.excerpt)}</p>
                </div>
                <button type="button" class="bookmark-del-btn" title="删除此书签" aria-label="删除书签">✕</button>
            `;
            card.addEventListener('click', () => {
                jumpToBookmark(bm);
                closeAllDrawers();
            });
            const delBtn = card.querySelector('.bookmark-del-btn');
            if (delBtn) {
                delBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    removeBookmark(bm.id);
                });
            }
            listEl.appendChild(card);
        });
    }

    // ===== 4.9 正文划线笔记引擎（锚定与还原算法见 reader-highlight.js） =====
    const MAX_HIGHLIGHT_LENGTH = 2000;
    let highlightFabHideTimer = null;
    let pendingHighlightRange = null;

    function loadHighlights() {
        try {
            state.highlights = readerRecords.readAnnotations(readerStorage, STORAGE_KEY_HIGHLIGHTS, true,
                () => showToast('部分划线格式异常，已保留原文。请先导出备份。', 6000));
            return true;
        } catch {
            showToast('本机划线暂时无法读取，原记录已保留。', 5000);
            return false;
        }
    }

    async function saveHighlights(change) {
        const uid = readerUserId;
        const active = () => readerSessionActive && readerUserId === uid;
        try {
            const result = await readerRecords.changeHighlights({
                storage: readerStorage, key: STORAGE_KEY_HIGHLIGHTS, uid, active,
                locks: window.navigator?.locks,
            }, change);
            if (!result || !active()) return null;
            state.highlights = result.map;
            updateHighlightCountBadge();
            return result;
        } catch {
            return null;
        }
    }

    function getBookHighlights(bookId) {
        bookId = bookId || state.currentBookId || 'prince';
        if (!Array.isArray(state.highlights[bookId])) state.highlights[bookId] = [];
        return state.highlights[bookId];
    }

    // 仅文字书籍的滑动/滚动模式支持划线；PDF 与 3D 翻书模式不渲染这套正文 DOM
    function highlightsSupported() {
        const book = state.currentBook;
        return !!(book && book.format !== 'pdf' && !state.isPdfMode && !state.openPageFlipInstance && window.ReaderHighlight);
    }

    function chapterContainers(content, section) {
        if (section) return [section];
        if (state.settings.mode !== 'scroll') return [content];
        // 长卷只枚举正文的直接子节点，避免重新遍历已经加载过的段落。
        return Array.from(content.children).filter(node => node.classList.contains('scroll-chapter-section'));
    }

    function applyChapterHighlights(section) {
        const content = document.getElementById('reader-content');
        if (!content || !highlightsSupported()) return;
        const list = getBookHighlights();
        for (const root of chapterContainers(content, section)) {
            const chapterIndex = root === content ? state.currentChapterIndex : Number(root.dataset.chapterIndex);
            const marks = list.filter(h => h && h.chapterIndex === chapterIndex);
            if (!marks.length && !root.querySelector('mark.reader-highlight')) continue;
            try {
                if (state.searchSession) window.ReaderHighlight.clearSearchMarks(root);
                window.ReaderHighlight.restoreHighlights(root, marks, {chapterIndex});
            } catch (err) {
                console.error('Highlight restore failed:', err);
            }
        }
    }

    function updateHighlightCountBadge() {
        const badge = document.getElementById('highlight-count-badge');
        if (!badge) return;
        badge.textContent = String(getBookHighlights().length);
    }

    function hideHighlightFab(immediate) {
        clearTimeout(highlightFabHideTimer);
        const doHide = () => {
            const fab = document.getElementById('reader-highlight-fab');
            if (fab) fab.hidden = true;
            pendingHighlightRange = null;
        };
        if (immediate) {
            doHide();
        } else {
            // 触屏点按按钮会先让选区塌缩，延迟隐藏才能保证这次点击生效
            highlightFabHideTimer = setTimeout(doHide, 300);
        }
    }

    function setHighlightMode(on) {
        if (on && !highlightsSupported()) {
            showToast('划线仅支持文字书籍的滑动或滚动阅读模式');
            return;
        }
        state.highlightMode = !!on;
        const stage = document.getElementById('reader-stage');
        if (stage) stage.classList.toggle('highlight-mode', state.highlightMode);
        const btn = document.getElementById('reader-btn-highlight-mode');
        if (btn) {
            btn.classList.toggle('active', state.highlightMode);
            btn.setAttribute('aria-pressed', String(state.highlightMode));
        }
        if (state.highlightMode) {
            showToast('划线模式已开启：选中文字后点“划线”；再点 ✎ 退出后可滑动翻页', 3200);
        } else {
            hideHighlightFab(true);
        }
    }

    function onHighlightSelectionChange() {
        if (!state.highlightMode) return;
        const content = document.getElementById('reader-content');
        const fab = document.getElementById('reader-highlight-fab');
        const sel = window.getSelection ? window.getSelection() : null;
        if (!content || !fab || !sel) return;
        if (sel.rangeCount === 0 || sel.isCollapsed) {
            hideHighlightFab(false);
            return;
        }
        const range = sel.getRangeAt(0);
        if (!range.intersectsNode(content)) {
            hideHighlightFab(false);
            return;
        }
        clearTimeout(highlightFabHideTimer);
        pendingHighlightRange = range.cloneRange();
        fab.hidden = false;
    }

    async function createHighlightFromSelection() {
        const content = document.getElementById('reader-content');
        if (!content || !highlightsSupported()) return;
        const sel = window.getSelection ? window.getSelection() : null;
        const range = (sel && sel.rangeCount > 0 && !sel.isCollapsed) ? sel.getRangeAt(0) : pendingHighlightRange;
        if (!range) {
            showToast('请先选中要划线的文字');
            return;
        }
        const bookId = state.currentBookId;
        let root = content;
        let chapterIndex = state.currentChapterIndex;
        if (state.settings.mode === 'scroll') {
            const sectionOf = node => (node.nodeType === 1 ? node : node.parentElement)?.closest('.scroll-chapter-section');
            root = sectionOf(range.startContainer);
            if (!root || root !== sectionOf(range.endContainer) || !content.contains(root)) {
                showToast('请在同一章内选择文字，跨章内容可以分开划线');
                return;
            }
            chapterIndex = Number(root.dataset.chapterIndex);
        }
        const anchor = window.ReaderHighlight.createHighlightAnchor(range, root, {
            bookId: state.currentBookId, chapterIndex
        });
        if (!anchor) {
            showToast('请先选中要划线的文字');
            return;
        }
        if (anchor.exact.length > MAX_HIGHLIGHT_LENGTH) {
            showToast('单次划线过长，请分段选择');
            return;
        }
        const chapter = state.currentBook?.chapters?.[chapterIndex];
        anchor.chapterTitle = chapter?.title || ('第 ' + (chapterIndex + 1) + ' 章');
        anchor.rawText = String(anchor.rawText || '').slice(0, MAX_HIGHLIGHT_LENGTH);

        const saved = await saveHighlights({kind:'add', bookId, mark:anchor});
        if (!readerSessionActive) return;
        if (!saved) {
            showToast('划线未能保存，请检查本机存储后重试。');
            return;
        }
        if (saved.full) {
            showToast('本书划线已达 ' + readerRecords.HIGHLIGHT_LIMIT + ' 条上限，请先导出笔记。');
            return;
        }
        if (state.currentBookId !== bookId || !root.isConnected) return;
        if (sel && sel.removeAllRanges) sel.removeAllRanges();
        hideHighlightFab(true);
        applyChapterHighlights(root);
        if (state.searchSession) applySearchHighlights(root);
        renderHighlightsList();
        showToast('已添加划线');
    }

    async function removeHighlight(highlightId) {
        const bookId = state.currentBookId;
        const saved = await saveHighlights({kind:'remove', bookId, id:highlightId});
        if (!readerSessionActive || state.currentBookId !== bookId) return;
        if (!saved) {
            showToast('划线未能移除，请检查本机存储后重试。');
            return;
        }
        applyChapterHighlights();
        if (state.searchSession) applySearchHighlights();
        renderHighlightsList();
        showToast('划线已移除');
    }

    // 定位跟随当前渲染任务，换书或切章会直接丢弃旧任务。失败后重试沿用同一个定位。
    function afterChapterReady(locate) {
        if (state.chapterLayout) state.chapterLayout.locate = locate;
        else locate();
    }

    function jumpToHighlight(h) {
        if (!highlightsSupported()) {
            showToast('当前阅读模式暂不支持定位划线，请切换为滑动或滚动模式');
            return;
        }
        closeAllDrawers();
        const locate = () => {
            const content = document.getElementById('reader-content');
            if (!content) return;
            const opts = {};
            if (state.settings.mode !== 'scroll') {
                // 分页是 CSS 多栏 + translateX：用相对正文容器的偏移量算出所在页，先翻页再闪烁
                opts.reveal = (first) => {
                    const viewport = document.getElementById('reader-viewport');
                    if (!viewport) return;
                    const gap = window.innerWidth >= 900 ? 60 : 48;
                    const step = (viewport.clientWidth || 360) + gap;
                    const rects = first.getClientRects();
                    const rect = rects.length ? rects[0] : first.getBoundingClientRect();
                    const rel = rect.left - content.getBoundingClientRect().left;
                    goToPage(Math.floor(Math.max(0, rel) / step) + 1);
                };
            }
            if (!window.ReaderHighlight.scrollToHighlight(content, h.id, opts)) {
                showToast('这处划线的原文已无法定位，可能书籍内容有变动');
            }
        };
        if (state.currentChapterIndex !== h.chapterIndex) goToChapter(h.chapterIndex, 1);
        afterChapterReady(locate);
    }

    function createHlEl(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text != null) el.textContent = text;
        return el;
    }

    function exportHighlightsMarkdown() {
        const list = getBookHighlights();
        if (!list || list.length === 0) {
            showToast('当前书籍暂无划线笔记可供导出');
            return;
        }
        const bookTitle = state.currentBook?.title || '读书笔记';
        const dateStr = new Date().toISOString().slice(0, 10);
        const timeStr = new Date().toLocaleString('zh-CN');

        const mdLines = [
            `# 《${bookTitle}》读书划线与笔记`,
            '',
            `> 导出时间：${timeStr}`,
            `> 划线总数：共 ${list.length} 条`,
            `> 来源平台：蓝昴空间 · 在线阅读器`,
            '',
            '---',
            ''
        ];

        // 按章节分组
        const byChapter = new Map();
        list.forEach(h => {
            const chIdx = h.chapterIndex || 0;
            if (!byChapter.has(chIdx)) byChapter.set(chIdx, []);
            byChapter.get(chIdx).push(h);
        });

        const sortedChapters = [...byChapter.keys()].sort((a, b) => a - b);
        sortedChapters.forEach(chIdx => {
            const chapterItems = byChapter.get(chIdx);
            const chapterTitle = chapterItems[0]?.chapterTitle || `第 ${chIdx + 1} 章`;
            mdLines.push(`### ${chapterTitle}`);
            mdLines.push('');
            chapterItems.forEach(h => {
                const text = (h.rawText || h.exact || '').trim();
                mdLines.push(`> “${text}”`);
                mdLines.push('');
            });
            mdLines.push('---');
            mdLines.push('');
        });

        const mdContent = mdLines.join('\n');
        const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `lanmao-notes-${encodeURIComponent(bookTitle)}-${dateStr}.md`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(`📑 成功导出 ${list.length} 条划线笔记为 Markdown 文件！`);
    }

    async function copyHighlightCard(h) {
        const bookTitle = state.currentBook?.title || '图书';
        const chapterTitle = h.chapterTitle || ('第 ' + ((h.chapterIndex || 0) + 1) + ' 章');
        const quoteText = String(h.rawText || h.exact || '').trim();
        const cardText = `“${quoteText}”\n\n——《${bookTitle}》· ${chapterTitle}\n（蓝昴空间 · 在线阅读器）`;

        let ok = false;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(cardText);
                ok = true;
            }
        } catch (_) {}

        if (!readerSessionActive) return false;
        if (!ok) {
            const ta = document.createElement('textarea');
            const focused = document.activeElement;
            try {
                ta.value = cardText;
                ta.readOnly = true;
                ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
                document.body.appendChild(ta);
                ta.select();
                ok = document.execCommand?.('copy') === true;
            } catch { ok = false; }
            finally {
                ta.remove();
                focused?.focus?.({preventScroll:true});
            }
        }

        if (ok) {
            showToast('书摘卡片已复制到剪贴板。');
        } else {
            const dialog = document.getElementById('reader-copy-dialog');
            const field = dialog.querySelector('textarea');
            field.value = cardText;
            dialog.onclose = () => { field.value = ''; };
            dialog.showModal();
            field.select();
        }
        return ok;
    }

    function renderHighlightsList() {
        const listEl = document.getElementById('reader-highlights-list');
        if (!listEl) return;
        const list = getBookHighlights();
        listEl.textContent = '';

        if (list.length === 0) {
            const empty = createHlEl('div', 'bookmark-empty');
            const icon = createHlEl('span', 'bookmark-empty-icon', '✎');
            icon.setAttribute('aria-hidden', 'true');
            empty.appendChild(icon);
            empty.appendChild(createHlEl('p', '', '本书暂无划线笔记'));
            empty.appendChild(createHlEl('small', '', '点击顶部 ✎ 开启划线模式，选中文字后点“划线”'));
            listEl.appendChild(empty);
            return;
        }

        // 顶部工具条：划线数量统计与导出 Markdown
        const toolbar = createHlEl('div', 'highlights-toolbar');
        toolbar.appendChild(createHlEl('span', 'highlights-stat', `共 ${list.length} 条划线笔记`));
        const exportBtn = createHlEl('button', 'btn-export-hl', '📥 导出 Markdown');
        exportBtn.type = 'button';
        exportBtn.id = 'btn-export-highlights';
        exportBtn.setAttribute('aria-label', '导出当前书籍所有划线笔记为 Markdown 文件');
        exportBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            exportHighlightsMarkdown();
        });
        toolbar.appendChild(exportBtn);
        listEl.appendChild(toolbar);

        list.forEach(h => {
            const card = createHlEl('div', 'bookmark-card highlight-card');
            card.setAttribute('role', 'button');
            card.tabIndex = 0;
            const info = createHlEl('div', 'bookmark-info');
            const header = createHlEl('div', 'bookmark-header');
            header.appendChild(createHlEl('span', 'bookmark-chapter', h.chapterTitle || ('第 ' + ((h.chapterIndex || 0) + 1) + ' 章')));
            info.appendChild(header);
            info.appendChild(createHlEl('p', 'bookmark-excerpt highlight-excerpt', h.rawText || h.exact || ''));

            const actionsGroup = createHlEl('div', 'highlight-actions-group');

            const copyBtn = createHlEl('button', 'bookmark-copy-btn', '📋');
            copyBtn.type = 'button';
            copyBtn.title = '复制书摘卡片';
            copyBtn.setAttribute('aria-label', '复制书摘卡片');
            copyBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                copyHighlightCard(h);
            });

            const del = createHlEl('button', 'bookmark-del-btn', '✕');
            del.type = 'button';
            del.title = '删除此划线';
            del.setAttribute('aria-label', '删除划线');
            del.addEventListener('click', (e) => {
                e.stopPropagation();
                removeHighlight(h.id);
            });

            const ask = createHlEl('button', 'bookmark-copy-btn', '提问');
            ask.type = 'button';
            ask.addEventListener('click', async event => {
                event.stopPropagation();
                const uid = readerUserId;
                try {
                    const {openCardEditor} = await import('./lib/review-cards.mjs?v=20261229a');
                    openCardEditor(uid, {...h,bookId:state.currentBookId}, state.currentBook?.title,
                        () => readerSessionActive && readerUserId === uid, showToast);
                } catch { showToast('复习卡暂时未能打开，请重试'); }
            });
            actionsGroup.appendChild(ask);
            actionsGroup.appendChild(copyBtn);
            actionsGroup.appendChild(del);

            card.appendChild(info);
            card.appendChild(actionsGroup);
            card.addEventListener('click', () => jumpToHighlight(h));
            card.addEventListener('keydown', (e) => {
                if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    jumpToHighlight(h);
                }
            });
            listEl.appendChild(card);
        });
    }

    function bindHighlightEvents() {
        const tabBtn = document.getElementById('tab-btn-highlights');
        if (tabBtn) tabBtn.addEventListener('click', () => switchTocTab('highlights'));
        const modeBtn = document.getElementById('reader-btn-highlight-mode');
        if (modeBtn) modeBtn.addEventListener('click', () => setHighlightMode(!state.highlightMode));
        const fab = document.getElementById('reader-highlight-fab');
        if (fab) {
            fab.addEventListener('mousedown', (e) => e.preventDefault());
            fab.addEventListener('click', createHighlightFromSelection);
        }
        document.addEventListener('selectionchange', onHighlightSelectionChange);
    }

    function switchTocTab(tabName) {
        state.activeTocTab = tabName;
        const tabBtnToc = document.getElementById('tab-btn-toc');
        const tabBtnBm = document.getElementById('tab-btn-bookmarks');
        const listToc = document.getElementById('reader-toc-list');
        const listBm = document.getElementById('reader-bookmarks-list');
        const tabBtnHl = document.getElementById('tab-btn-highlights');
        const listHl = document.getElementById('reader-highlights-list');
        const tabBtnSearch = document.getElementById('tab-btn-search');
        const panelSearch = document.getElementById('reader-search-panel');

        if (tabBtnToc) {
            tabBtnToc.classList.toggle('active', tabName === 'toc');
            tabBtnToc.setAttribute('aria-selected', String(tabName === 'toc'));
        }
        if (tabBtnBm) {
            tabBtnBm.classList.toggle('active', tabName === 'bookmarks');
            tabBtnBm.setAttribute('aria-selected', String(tabName === 'bookmarks'));
        }
        if (listToc) listToc.hidden = tabName !== 'toc';
        if (listBm) listBm.hidden = tabName !== 'bookmarks';
        if (tabBtnHl) {
            tabBtnHl.classList.toggle('active', tabName === 'highlights');
            tabBtnHl.setAttribute('aria-selected', String(tabName === 'highlights'));
        }
        if (listHl) listHl.hidden = tabName !== 'highlights';

        if (tabBtnSearch) {
            tabBtnSearch.classList.toggle('active', tabName === 'search');
            tabBtnSearch.setAttribute('aria-selected', String(tabName === 'search'));
        }
        if (panelSearch) panelSearch.hidden = tabName !== 'search';

        if (tabName === 'highlights') {
            renderHighlightsList();
        } else if (tabName === 'bookmarks') {
            renderBookmarksList();
        } else if (tabName === 'search') {
            const searchInput = document.getElementById('reader-inbook-search-input');
            if (searchInput) {
                if (!searchInput.closest('[hidden]')) searchInput.focus({preventScroll: true});
                if (!searchInput.value.trim()) {
                    searchInBook('');
                }
            }
        } else {
            highlightActiveToc(true);
        }
    }

    // ===== 4.6 正文全文检索与上下文跳转系统 (In-Book Search Engine) =====
    function escapeRegex(str) {
        return (str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function renderSearchEmptyState(container, type, param) {
        if (!container) return;
        container.replaceChildren();
        const wrap = document.createElement('div');
        wrap.className = 'inbook-search-empty';

        const icon = document.createElement('span');
        icon.className = 'empty-icon';

        const title = document.createElement('div');
        title.className = 'empty-title';

        const desc = document.createElement('div');
        desc.className = 'empty-desc';

        if (type === 'initial') {
            icon.textContent = '📖';
            title.textContent = '正文全文检索';
            desc.textContent = '搜索全书正文，点选结果跳转，也可以随时返回原位。';
            const hint = document.createElement('div');
            hint.innerHTML = '快捷键：<kbd>Ctrl</kbd> + <kbd>F</kbd>';
            wrap.appendChild(icon);
            wrap.appendChild(title);
            wrap.appendChild(desc);
            wrap.appendChild(hint);
        } else if (type === 'no-results') {
            icon.textContent = '🔍';
            title.textContent = '未找到相关内容';
            desc.textContent = `当前书籍中未检索到包含 “${param || ''}” 的段落，请尝试其他关键词。`;
            wrap.appendChild(icon);
            wrap.appendChild(title);
            wrap.appendChild(desc);
        } else if (type === 'pdf') {
            icon.textContent = '📑';
            title.textContent = 'PDF 固定版面';
            desc.textContent = '当前文档暂不支持正文检索，可以通过目录或进度条跳页。';
            wrap.appendChild(icon);
            wrap.appendChild(title);
            wrap.appendChild(desc);
        } else {
            icon.textContent = '📂';
            title.textContent = '暂无内容';
            desc.textContent = '当前书籍暂无可供检索的章节文本。';
            wrap.appendChild(icon);
            wrap.appendChild(title);
            wrap.appendChild(desc);
        }
        container.appendChild(wrap);
    }

    function searchInBook(query) {
        const resultsContainer = document.getElementById('reader-inbook-search-results');
        const metaContainer = document.getElementById('reader-inbook-search-meta');
        const badge = document.getElementById('search-count-badge');
        if (!resultsContainer) return;

        const reqSeq = ++searchRequestSeq;
        const trimmed = (query || '').trim();
        if (!trimmed) {
            if (badge) {
                badge.textContent = '0';
                badge.hidden = true;
            }
            if (metaContainer) {
                metaContainer.innerHTML = '<span class="meta-hint">输入关键词检索全书正文</span>';
            }
            renderSearchEmptyState(resultsContainer, 'initial');
            return;
        }

        const book = state.currentBook;
        if (!book) return;

        if (book.format === 'pdf') {
            if (metaContainer) metaContainer.textContent = 'PDF 格式';
            renderSearchEmptyState(resultsContainer, 'pdf');
            return;
        }

        if (!Array.isArray(book.chapters) || book.chapters.length === 0) {
            if (metaContainer) metaContainer.textContent = '暂无章节内容';
            renderSearchEmptyState(resultsContainer, 'empty');
            return;
        }

        const finishSearchRender = (matches, matchedChapters, truncated = false) => {
            if (badge) {
                badge.textContent = truncated ? `${matches.length}+` : String(matches.length);
                badge.hidden = matches.length === 0;
            }
            if (matches.length === 0) {
                if (metaContainer) {
                    metaContainer.textContent = '共找到 0 处匹配';
                }
                renderSearchEmptyState(resultsContainer, 'no-results', trimmed);
                return;
            }
            if (metaContainer) {
                metaContainer.textContent = truncated
                    ? `仅显示前 ${matches.length} 处匹配，可输入更完整的关键词`
                    : `共找到 ${matches.length} 处匹配（${matchedChapters} 个章节）`;
            }
            renderSearchResults(matches, trimmed);
        };

        const isCurrent = () => readerSessionActive && reqSeq === searchRequestSeq &&
            state.currentBook === book && state.activeView === 'reader';
        if (badge) badge.hidden = true;
        resultsContainer.replaceChildren();
        if (metaContainer) metaContainer.textContent = '正在检索全书…';
        searchBookBatches(book, trimmed, isCurrent).then(result => {
            if (!result || !isCurrent()) return;
            finishSearchRender(result.matches, result.matchedChapters, result.truncated);
        }).catch(() => {
            if (!isCurrent()) return;
            if (metaContainer) metaContainer.textContent = '未能完成全文搜索';
            showReadRetry(resultsContainer, '部分章节暂时无法检索，请重试。', () => {
                if (isCurrent()) searchInBook(query);
            });
        });
    }

    function renderSearchResults(matches, query) {
        const resultsContainer = document.getElementById('reader-inbook-search-results');
        if (!resultsContainer) return;
        resultsContainer.replaceChildren();

        resultsContainer.scrollTop = 0;
        const totals = new Map();
        for (const match of matches) totals.set(match.chapterIndex, (totals.get(match.chapterIndex) || 0) + 1);

        const batchSize = 40;
        let index = 0;
        let group = null;
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'search-results-more';
        function appendBatch() {
            const keyboard = document.activeElement === more;
            more.remove();
            const end = Math.min(matches.length, index + batchSize);
            const fragment = document.createDocumentFragment();
            let first;
            for (; index < end; index++) {
                const match = matches[index];
                if (!group || match.chapterIndex !== matches[index - 1].chapterIndex) {
                    group = document.createElement('div');
                    group.className = 'search-chapter-group';
                    const header = document.createElement('div');
                    header.className = 'search-chapter-header';
                    const title = document.createElement('span');
                    title.className = 'search-chapter-title';
                    title.textContent = match.chapterTitle;
                    const count = document.createElement('span');
                    count.className = 'search-chapter-count';
                    count.textContent = `${totals.get(match.chapterIndex)} 处`;
                    header.append(title, count);
                    group.appendChild(header);
                    fragment.appendChild(group);
                }
                const card = document.createElement('button');
                card.type = 'button';
                card.className = 'search-result-card';
                card.dataset.matchId = match.id;
                const snippet = document.createElement('span');
                snippet.className = 'search-result-snippet';
                const mark = document.createElement('mark');
                mark.className = 'search-snippet-match';
                mark.textContent = match.matchText;
                snippet.append(match.prefix, mark, match.suffix);
                card.appendChild(snippet);
                card.addEventListener('click', () => jumpToSearchResult(match, matches, query));
                group.appendChild(card);
                if (!first) first = card;
            }
            if (index < matches.length) {
                more.textContent = `继续显示 ${Math.min(batchSize, matches.length - index)} 处（已显示 ${index}/${matches.length}）`;
                fragment.appendChild(more);
            }
            resultsContainer.appendChild(fragment);
            if (keyboard) first?.focus({preventScroll: true});
        }
        more.addEventListener('click', appendBatch);
        appendBatch();
    }

    function jumpToSearchResult(match, matches, query) {
        if (!match || !matches) return;
        const viewport = document.getElementById('reader-viewport');
        
        if (!state.searchSession || state.searchSession.query !== query || state.searchSession.matches !== matches) {
            if (state.searchSession) exitSearchSession();
            const section = document.getElementById('scroll-chapter-' + state.currentChapterIndex);
            state.searchSession = {
                query,
                matches,
                currentMatchIdx: matches.indexOf(match),
                origin: {
                    chapterIndex: state.currentChapterIndex,
                    page: state.currentPage,
                    scrollTop: viewport ? viewport.scrollTop : 0,
                    chapterOffset: viewport && section ? viewport.scrollTop - section.offsetTop : null
                }
            };
        } else {
            state.searchSession.currentMatchIdx = matches.indexOf(match);
        }

        if (window.innerWidth < 900) {
            closeAllDrawers();
        }

        const targetChapterIdx = match.chapterIndex;
        const session = state.searchSession;
        const locate = () => {
            if (state.searchSession !== session || session.matches[session.currentMatchIdx] !== match) return;
            const content = document.getElementById('reader-content');
            if (!content) return;
            let activeHit = activateSearchHit(content, match);
            if (!activeHit) {
                applySearchHighlights();
                activeHit = activateSearchHit(content, match);
            }
            if (activeHit) {
                if (state.settings.mode !== 'scroll') {
                    const gap = window.innerWidth >= 900 ? 60 : 48;
                    const step = (viewport?.clientWidth || 360) + gap;
                    const rects = activeHit.getClientRects();
                    const rect = rects.length ? rects[0] : activeHit.getBoundingClientRect();
                    const rel = rect.left - content.getBoundingClientRect().left;
                    goToPage(Math.floor(Math.max(0, rel) / step) + 1);
                } else {
                    activeHit.scrollIntoView({ behavior: readerScrollBehavior(), block: 'center' });
                }
            }
            updateSearchDock();
        };

        if (state.currentChapterIndex !== targetChapterIdx) renderChapter(targetChapterIdx, 1);
        afterChapterReady(locate);
    }

    function activateSearchHit(content, match) {
        let first = null;
        for (const hit of content.querySelectorAll('mark.reader-search-hit')) {
            const active = hit.dataset.matchId === match.id;
            hit.classList.toggle('active', active);
            if (!first && active) first = hit;
        }
        return first;
    }

    function applySearchHighlights(section) {
        const session = state.searchSession;
        if (!session?.query || !window.ReaderHighlight?.markSearchMatches) return;
        const content = document.getElementById('reader-content');
        if (!content) return;
        const regex = new RegExp(escapeRegex(session.query.trim()), 'gi');
        for (const root of chapterContainers(content, section)) {
            const index = root === content ? state.currentChapterIndex : Number(root.dataset.chapterIndex);
            const matches = session.matches.filter(match => match.chapterIndex === index);
            window.ReaderHighlight.clearSearchMarks(root);
            if (matches.length) window.ReaderHighlight.markSearchMatches(root, regex, matches);
        }
        const current = session.matches[session.currentMatchIdx];
        if (current) activateSearchHit(content, current);
    }

    function navigateSearchMatch(direction) {
        if (!state.searchSession || !state.searchSession.matches.length) return;
        const s = state.searchSession;
        s.currentMatchIdx = (s.currentMatchIdx + direction + s.matches.length) % s.matches.length;
        const nextMatch = s.matches[s.currentMatchIdx];
        jumpToSearchResult(nextMatch, s.matches, s.query);
    }

    function returnToSearchOrigin() {
        if (!state.searchSession || !state.searchSession.origin) return;
        const origin = state.searchSession.origin;
        exitSearchSession();
        goToChapter(origin.chapterIndex, origin.page);
        afterChapterReady(() => {
            if (state.settings.mode === 'scroll') {
                const vp = document.getElementById('reader-viewport');
                const section = document.getElementById('scroll-chapter-' + origin.chapterIndex);
                if (vp) vp.scrollTop = section && Number.isFinite(origin.chapterOffset)
                    ? section.offsetTop + origin.chapterOffset : origin.scrollTop || 0;
            }
            showToast('已返回搜索前阅读位置');
        });
    }

    function exitSearchSession() {
        state.searchSession = null;
        const dock = document.getElementById('reader-search-dock');
        if (dock) dock.hidden = true;
        const content = document.getElementById('reader-content');
        if (content) window.ReaderHighlight?.clearSearchMarks?.(content);
    }

    function updateSearchDock() {
        const dock = document.getElementById('reader-search-dock');
        if (!dock) return;
        if (!state.searchSession || !state.searchSession.matches.length) {
            dock.hidden = true;
            return;
        }
        const { query, matches, currentMatchIdx } = state.searchSession;
        const queryEl = document.getElementById('search-dock-query');
        const counterEl = document.getElementById('search-dock-counter');
        if (queryEl) queryEl.textContent = query;
        if (counterEl) counterEl.textContent = `${currentMatchIdx + 1} / ${matches.length}`;
        dock.hidden = false;
    }

    function initInBookSearch() {
        const topBtnSearch = document.getElementById('reader-btn-search');
        if (topBtnSearch) {
            topBtnSearch.addEventListener('click', () => {
                openDrawer('drawer-toc');
                switchTocTab('search');
            });
        }

        const tabBtnSearch = document.getElementById('tab-btn-search');
        if (tabBtnSearch) {
            tabBtnSearch.addEventListener('click', () => switchTocTab('search'));
        }

        const input = document.getElementById('reader-inbook-search-input');
        const clearBtn = document.getElementById('reader-inbook-search-clear');
        let searchTimer = null;
        if (input) {
            input.addEventListener('input', () => {
                clearTimeout(searchTimer);
                const seq = ++searchRequestSeq;
                if (state.searchSession && state.searchSession.query !== input.value.trim()) exitSearchSession();
                const val = input.value;
                if (clearBtn) clearBtn.hidden = !val;
                const badge = document.getElementById('search-count-badge');
                if (badge) badge.hidden = true;
                document.getElementById('reader-inbook-search-results')?.replaceChildren();
                if (!val.trim()) {
                    searchInBook('');
                    return;
                }
                const meta = document.getElementById('reader-inbook-search-meta');
                if (meta) meta.textContent = '正在检索全书…';
                searchTimer = setTimeout(() => {
                    if (seq !== searchRequestSeq || !readerSessionActive || state.activeView !== 'reader') return;
                    searchInBook(val);
                }, 160);
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing) {
                    e.preventDefault();
                    clearTimeout(searchTimer);
                    if (state.searchSession?.matches.length && state.searchSession.query === input.value.trim()) {
                        navigateSearchMatch(e.shiftKey ? -1 : 1);
                    } else {
                        searchInBook(input.value);
                    }
                }
            });
        }

        if (clearBtn && input) {
            clearBtn.addEventListener('click', () => {
                clearTimeout(searchTimer);
                input.value = '';
                clearBtn.hidden = true;
                if (state.searchSession) exitSearchSession();
                searchInBook('');
                input.focus();
            });
        }

        const btnPrev = document.getElementById('btn-search-prev');
        if (btnPrev) {
            btnPrev.addEventListener('click', () => navigateSearchMatch(-1));
        }

        const btnNext = document.getElementById('btn-search-next');
        if (btnNext) {
            btnNext.addEventListener('click', () => navigateSearchMatch(1));
        }

        const btnReturn = document.getElementById('btn-search-return');
        if (btnReturn) {
            btnReturn.addEventListener('click', returnToSearchOrigin);
        }

        const btnExit = document.getElementById('btn-search-exit');
        if (btnExit) {
            btnExit.addEventListener('click', exitSearchSession);
        }

        // 全局键盘监听：Ctrl+F 与 F3 / Esc
        document.addEventListener('keydown', (e) => {
            if (state.activeView !== 'reader' || e.isComposing || e.defaultPrevented ||
                document.querySelector('dialog[open]') || document.querySelector('.reader-drawer:not([hidden])')) return;

            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
                const activeTag = (document.activeElement && document.activeElement.tagName) || '';
                if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
                    e.preventDefault();
                    openDrawer('drawer-toc');
                    switchTocTab('search');
                    return;
                }
            }

            if (state.searchSession) {
                if (e.key === 'F3') {
                    e.preventDefault();
                    navigateSearchMatch(e.shiftKey ? -1 : 1);
                } else if (e.key === 'Escape') {
                    exitSearchSession();
                }
            }
        });
    }

    // ===== 5. UI 应用与主题切换 =====
    function applySettings() {
        // 这一整段全在改影响排版的 CSS 变量，动完长卷分区的顶边就不作数了。
        invalidateScrollSections();
        // 主题设置
        document.documentElement.dataset.readerTheme = state.settings.theme;
        document.querySelectorAll('.theme-chip').forEach(chip => {
            chip.classList.toggle('active', chip.dataset.theme === state.settings.theme);
        });

        // 字号设置
        document.documentElement.style.setProperty('--r-font-size', state.settings.fontSize + 'px');
        const valFont = document.getElementById('val-font-size');
        if (valFont) valFont.textContent = state.settings.fontSize + ' px';

        // 行距、段距与阅读版心宽度设置
        document.documentElement.style.setProperty('--r-line-height', String(state.settings.lineHeight || 1.8));
        document.querySelectorAll('#line-height-chips .setting-chip').forEach(chip => {
            chip.classList.toggle('active', Number(chip.dataset.lh) === state.settings.lineHeight);
        });

        document.documentElement.style.setProperty('--r-para-spacing', state.settings.paraSpacing || '1.0em');
        document.querySelectorAll('#para-spacing-chips .setting-chip').forEach(chip => {
            chip.classList.toggle('active', chip.dataset.ps === state.settings.paraSpacing);
        });

        document.documentElement.style.setProperty('--r-max-width', state.settings.pageWidth || '840px');
        document.querySelectorAll('#page-width-chips .setting-chip').forEach(chip => {
            chip.classList.toggle('active', chip.dataset.width === state.settings.pageWidth);
        });

        // 字体风格
        const content = document.getElementById('reader-content');
        if (content) {
            content.classList.remove('font-system', 'font-serif', 'font-kaiti');
            content.classList.add('font-' + state.settings.fontFamily);
        }
        document.querySelectorAll('.font-family-chip').forEach(chip => {
            chip.classList.toggle('active', chip.dataset.font === state.settings.fontFamily);
        });

        // 翻页模式与 3D 书卷动效
        const stage = document.getElementById('reader-stage');
        if (stage) {
            stage.classList.toggle('mode-scroll', !state.isPdfMode && state.settings.mode === 'scroll');
            stage.classList.toggle('pdf-active', Boolean(state.isPdfMode));
        }
        document.querySelectorAll('.flip-anim-chip').forEach(chip => {
            chip.classList.toggle('active', chip.dataset.anim === state.settings.animMode);
        });

        // 翻页纸张音效状态
        const btnSound = document.getElementById('btn-toggle-sound');
        const soundText = document.getElementById('sound-status-text');
        if (btnSound && soundText) {
            btnSound.classList.toggle('active', state.settings.soundEnabled);
            btnSound.setAttribute('aria-pressed', String(state.settings.soundEnabled));
            soundText.textContent = state.settings.soundEnabled ? '已开启' : '已静音';
        }

        // PDF 模式专属排版防呆指示
        const pdfNotice = document.getElementById('pdf-settings-notice');
        if (pdfNotice) {
            pdfNotice.hidden = !state.isPdfMode;
        }
        const settingsDrawer = document.getElementById('drawer-settings');
        if (settingsDrawer) {
            settingsDrawer.classList.toggle('pdf-reading-mode', Boolean(state.isPdfMode));
        }

        // 手机音量键翻页状态
        const btnVolume = document.getElementById('btn-toggle-volume-flip');
        const volumeText = document.getElementById('volume-flip-status-text');
        if (btnVolume && volumeText) {
            const isVolActive = !!state.settings.volumeKeyEnabled;
            btnVolume.classList.toggle('active', isVolActive);
            btnVolume.setAttribute('aria-pressed', String(isVolActive));
            volumeText.textContent = isVolActive ? '已开启' : '已关闭';
            const icon = btnVolume.querySelector('.sound-status-icon');
            if (icon) {
                icon.textContent = isVolActive ? '📱' : '🔘';
            }
        }

        // 底栏一键切换阅读模式状态与图标文本同步
        const btnModeToggle = document.getElementById('reader-btn-mode-toggle');
        const dockModeIcon = document.getElementById('dock-mode-icon');
        const dockModeText = document.getElementById('dock-mode-text');
        if (btnModeToggle && dockModeIcon && dockModeText) {
            const isScroll = !state.isPdfMode && state.settings.mode === 'scroll';
            btnModeToggle.disabled = Boolean(state.isPdfMode);
            btnModeToggle.classList.toggle('active', isScroll);
            btnModeToggle.setAttribute('aria-pressed', String(isScroll));
            if (state.isPdfMode) {
                dockModeIcon.textContent = '📄';
                dockModeText.textContent = '固定分页';
                btnModeToggle.title = 'PDF 使用原文档页码';
            } else if (isScroll) {
                dockModeIcon.textContent = '📖';
                dockModeText.textContent = '左右翻页';
                btnModeToggle.title = '当前为长卷连续滚动，点击切换至左右分页翻页';
            } else {
                dockModeIcon.textContent = '📜';
                dockModeText.textContent = '上下长卷';
                btnModeToggle.title = '当前为左右分页翻页，点击切换至无限连续长卷';
            }
        }

        // 重新计算分页
        requestAnimationFrame(() => {
            updatePaginationMetrics();
        });
    }

    // ===== 6. 菜单与抽屉控制 =====
    function toggleMenu() {
        setMenuVisibility(!state.menuVisible);
    }

    function showMenu() {
        setMenuVisibility(true);
    }

    function hideMenu() {
        setMenuVisibility(false);
    }

    function setMenuVisibility(visible) {
        state.menuVisible = visible;
        const topbar = document.getElementById('reader-topbar');
        const bottombar = document.getElementById('reader-bottombar');
        if (topbar) topbar.classList.toggle('menu-hidden', !visible);
        if (bottombar) bottombar.classList.toggle('menu-hidden', !visible);
        if (visible) updateBookmarkButtonState();
    }

    let lastDrawerTrigger = null;

    function openDrawer(drawerId, triggerEl) {
        const previous = lastDrawerTrigger || document.activeElement;
        closeAllDrawers();
        lastDrawerTrigger = triggerEl || (previous && previous !== document.body ? previous : null);
        const drawer = document.getElementById(drawerId);
        const backdrop = document.getElementById('reader-backdrop');
        const stage = document.getElementById('reader-stage');
        if (drawer) {
            drawer.hidden = false;
            const initial = drawer.querySelector('[role="tab"][aria-selected="true"]') || drawer.querySelector('.drawer-close-btn');
            initial?.focus({preventScroll: true});
        }
        if (backdrop) backdrop.hidden = false;
        if (stage) stage.classList.add('drawer-opened');

        // 目录抽屉自动将当前阅读章节居中滚入可视区
        if (drawerId === 'drawer-toc' && drawer) highlightActiveToc(true);
    }

    function closeAllDrawers() {
        const drawers = ['drawer-toc', 'drawer-settings', 'drawer-bookshelf', 'drawer-online-search'];
        drawers.forEach(id => {
            const el = document.getElementById(id);
            if (el) el.hidden = true;
        });
        const backdrop = document.getElementById('reader-backdrop');
        const stage = document.getElementById('reader-stage');
        if (backdrop) backdrop.hidden = true;
        if (stage) stage.classList.remove('drawer-opened');
        if (lastDrawerTrigger && typeof lastDrawerTrigger.focus === 'function') {
            try { lastDrawerTrigger.focus({ preventScroll: true }); } catch (_) {}
            lastDrawerTrigger = null;
        }
    }

    function closeDrawer(drawerId) {
        if (drawerId) {
            const el = document.getElementById(drawerId);
            if (el) el.hidden = true;
        }
        closeAllDrawers();
    }

    
    // ===== 6.5 双视图切换与书架大厅管理 =====
    function switchView(viewName, bookId, chapterIndex, page, pushHistory = true) {
        const shelfView = document.getElementById('view-bookshelf');
        const readerView = document.getElementById('view-reader');
        if (!shelfView || !readerView) return;

        if (viewName === 'reader') {
            shelfView.hidden = true;
            readerView.hidden = false;
            state.activeView = 'reader';

            const targetBookId = bookId || state.currentBookId || 'prince';
            const targetChapter = typeof chapterIndex === 'number' ? chapterIndex : (state.currentChapterIndex || 0);
            const targetPage = typeof page === 'number' ? page : (state.currentPage || 1);

            loadBook(targetBookId, targetChapter, targetPage);
            hideMenu();
            // 外壳已经写入目标地址。子页重复 pushState 会让一次返回仍停在原地。
            if (pushHistory === null) return;

            try {
                const url = new URL(window.location.href);
                url.searchParams.set('book', targetBookId);
                const historyState = { view: 'reader', bookId: targetBookId };
                if (pushHistory) {
                    window.history.pushState(historyState, '', url.toString());
                } else {
                    window.history.replaceState(historyState, '', url.toString());
                }
            } catch (_) {}
        } else {
            if (state.activeView === 'reader') {
                saveProgress();
            }
            chapterRenderId++;
            state.chapterLayout = null;
            searchRequestSeq++;
            destroyOpenPageFlip();
            destroyPdfBook();
            if (typeof stopTTS === 'function') stopTTS();
            readerView.hidden = true;
            shelfView.hidden = false;
            state.activeView = 'bookshelf';

            unloadStoredBook(state.currentBook);
            trimReaderMemory();
            document.getElementById('reader-content')?.replaceChildren();
            document.getElementById('reader-toc-list')?.replaceChildren();
            toc = null;
            closeAllDrawers();
            notifyReaderBookContext('bookshelf');
            refreshBookshelf();

            try {
                const url = new URL(window.location.href);
                url.searchParams.delete('book');
                const historyState = { view: 'bookshelf' };
                if (pushHistory) {
                    window.history.pushState(historyState, '', url.toString());
                } else {
                    window.history.replaceState(historyState, '', url.toString());
                }
            } catch (_) {}
        }
    }

    // 顶部推荐和下方书目从同一条记录生成封面，阅读位置单独计算。
    const guideMarks = {prince: 'orbit', solitude: 'leaves', flow: 'time'};
    function shelfCoverMarkup(b) {
        const theme = b.coverTheme || getCoverThemeByTitle(b.title);
        const coverImg = b.coverUrl || b.cover;
        const mark = Object.hasOwn(guideMarks, b.id) ? guideMarks[b.id] : '';
        const title = escapeHtml(b.title).replace('》', mark ? '》<br>' : '》<wbr>');
        return `
            <div class="card-cover-wrap cover-style-${escapeHtml(theme)}" aria-hidden="true">
                ${coverImg ? `<img src="${escapeHtml(coverImg)}" class="card-cover-img" alt="" loading="lazy">` : `
                    <div class="card-cover-generated">
                        <div class="cover-gen-frame">
                            ${mark ? `<svg class="cover-mark" viewBox="0 0 110 72" aria-hidden="true"><use href="/images/cover-marks.svg#${mark}"/></svg>` : ''}
                            <div class="cover-gen-title">${title}</div>
                            <div class="cover-gen-author">${escapeHtml(b.author || '佚名')}</div>
                        </div>
                        <div class="cover-gen-bottom-tag">${escapeHtml(b.format === 'pdf' ? 'PDF' : (b.tag || '经典'))}</div>
                    </div>
                `}
                <div class="card-cover-spine"></div>
                <div class="card-cover-edge"></div>
            </div>
        `;
    }

    function hasStartedReading(record) {
        return !!record && (record.hasRead === true || record.chapterIndex > 0 ||
            record.page > 1 || record.scrollRatio > 0);
    }

    function refreshBookshelf() {
        const {last, byBook} = readProgress();
        updateBookshelfHero(last);
        renderBookshelfGrid(byBook);
    }

    function updateBookshelfHero(saved) {
        const heroCard = document.getElementById('shelf-hero-card');
        if (!heroCard) return;

        let bookId = 'prince';
        let chapterIndex = 0;
        let page = 1;

        if (saved && saved.bookId && state.books[saved.bookId]) {
            bookId = saved.bookId;
            chapterIndex = saved.chapterIndex || 0;
            page = saved.page || 1;
        }

        const book = state.books[bookId] || BUILTIN_BOOKS.prince;
        const heroStatus = document.getElementById('shelf-hero-status');
        const heroTitle = document.getElementById('shelf-hero-title');
        const heroAuthor = document.getElementById('shelf-hero-author');
        const heroChapter = document.getElementById('shelf-hero-chapter');
        const heroBar = document.getElementById('shelf-hero-bar');
        const heroPct = document.getElementById('shelf-hero-pct');
        const heroCover = document.getElementById('shelf-hero-cover');

        if (heroCover) heroCover.innerHTML = shelfCoverMarkup(book);
        if (heroTitle) heroTitle.textContent = book.title;
        if (heroAuthor) heroAuthor.textContent = book.author || '经典著作';

        const chapter = (book.chapters && book.chapters[chapterIndex]) ? book.chapters[chapterIndex] : null;
        if (heroChapter) {
            heroChapter.textContent = book.format === 'pdf' ? `第 ${page} 页` : chapter ? chapter.title : '第一章';
        }

        const isRead = hasStartedReading(saved) && (saved.bookId === bookId || !saved.bookId);
        let pct = 0;
        if (isRead) {
            const isScroll = saved && (saved.mode === 'scroll' || (saved.totalPages === 1 && typeof saved.scrollRatio === 'number' && saved.scrollRatio > 0));
            pct = calculateReadingProgress(book, chapterIndex, page, saved.totalPages, saved.scrollRatio, isScroll);
        }
        if (heroStatus) heroStatus.textContent = isRead ? '最近在读' : '推荐试读';
        if (heroBar) heroBar.style.width = pct + '%';
        if (heroPct) {
            heroPct.textContent = pct > 0 ? `已读 ${pct}%` : isRead ? '已开始阅读' : book.format === 'pdf' ? '未读 · 第 1 页' : '未读 · 第 1 章';
        }
        const continueBtn = document.getElementById('shelf-hero-continue-btn');
        if (continueBtn) {
            const btnSpan = continueBtn.querySelector('span');
            if (btnSpan) btnSpan.textContent = isRead ? '▶ 继续阅读' : '▶ 开始阅读';
        }

        if (continueBtn) {
            continueBtn.onclick = () => {
                const latest = loadBookProgress(bookId);
                switchView('reader', bookId, latest?.chapterIndex ?? chapterIndex, latest?.page ?? page);
            };
        }
    }

    let filterBookshelfGrid = null;
    // 书目替换时键随旧对象回收，排序和进度同步时复用未变的卡片与封面。
    const shelfCards = new WeakMap();

    function renderBookshelfGrid(positions = readProgress().byBook) {
        const grid = document.getElementById('shelf-books-grid');
        if (!grid) return;

        const mode = state.shelfViewMode || 'grid';
        grid.className = 'shelf-books-grid view-' + mode;

        // 同步视图切换按钮激活态与无障碍状态
        document.querySelectorAll('#shelf-view-switcher .view-switch-btn').forEach(btn => {
            const isActive = btn.dataset.mode === mode;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-checked', String(isActive));
            btn.tabIndex = isActive ? 0 : -1;
        });

        // 同步排序下拉选框值
        const sortSelect = document.getElementById('shelf-sort-select');
        if (sortSelect && sortSelect.value !== state.shelfSortBy) {
            sortSelect.value = state.shelfSortBy || 'recent';
        }

        const bookKeys = Object.keys(state.books);
        const bookList = bookKeys.map(k => state.books[k]).filter(Boolean);

        // 统一提取每本书的最新进度、百分比与时间戳
        const bookMetaMap = {};
        bookList.forEach(b => {
            const prog = loadBookProgress(b.id, positions);
            const isScroll = prog && (prog.mode === 'scroll' || (prog.totalPages === 1 && typeof prog.scrollRatio === 'number' && prog.scrollRatio > 0));
            const pct = hasStartedReading(prog) ? calculateReadingProgress(b, prog.chapterIndex, prog.page, prog.totalPages, prog.scrollRatio, isScroll) : 0;
            const ts = prog && prog.timestamp ? prog.timestamp : (b.addedAt || 0);
            bookMetaMap[b.id] = { pct, ts, prog };
        });

        // 按指定策略排序
        const sortBy = state.shelfSortBy || 'recent';
        bookList.sort((a, b) => {
            const metaA = bookMetaMap[a.id] || { pct: 0, ts: 0 };
            const metaB = bookMetaMap[b.id] || { pct: 0, ts: 0 };
            if (sortBy === 'recent') {
                return (metaB.ts || 0) - (metaA.ts || 0);
            }
            if (sortBy === 'progress') {
                return (metaB.pct || 0) - (metaA.pct || 0);
            }
            if (sortBy === 'date') {
                return (b.addedAt || 0) - (a.addedAt || 0);
            }
            if (sortBy === 'title') {
                return (a.title || '').localeCompare(b.title || '', 'zh-CN');
            }
            return 0;
        });

        // 更新书籍计数徽章
        const countBadge = document.getElementById('shelf-books-count');
        if (countBadge) {
            countBadge.textContent = `(${bookList.length} 本)`;
        }

        const cards = bookList.map(b => {
            const isCustom = !BUILTIN_BOOKS[b.id];
            const isPdf = b.format === 'pdf';
            const meta = bookMetaMap[b.id] || { pct: 0, ts: 0 };
            const pct = meta.pct || 0;
            const tagLabel = isPdf ? 'PDF' : (b.tag || (isCustom ? '本地离线' : '典藏'));
            const author = b.author || (isPdf ? '本地 PDF' : isCustom ? '本地导入' : '佚名');
            const pages = meta.prog?.totalPages || b.totalPages;
            const lengthLabel = isPdf ? (pages > 1 ? `共 ${pages} 页` : 'PDF 文档') :
                b.chapters ? `共 ${b.chapters.length} 章` : '单文件';
            const timeLabel = mode === 'list' ? formatTimeAgo(meta.ts) : '';
            const started = hasStartedReading(meta.prog);
            const prior = shelfCards.get(b);
            if (prior && prior.mode === mode && prior.pct === pct && prior.started === started &&
                prior.lengthLabel === lengthLabel && prior.timeLabel === timeLabel) return prior.card;
            const card = document.createElement('div');
            card.className = `book-card-item ${isCustom ? 'custom-card' : 'builtin-card'}`;
            card.dataset.book = b.id;
            card.dataset.search = `${b.title}\n${author}`.toLowerCase();
            card.tabIndex = 0;
            card.setAttribute('role', 'button');

            const coverHtml = shelfCoverMarkup(b);

            const delButtonHtml = isCustom
                ? `<button type="button" class="card-delete-btn" data-delete-book="${escapeHtml(b.id)}" title="移除此本地书籍" aria-label="移除此书籍">✕</button>`
                : '';

            const progressBadgeHtml = `
                <div class="card-progress-pill">
                    <div class="card-progress-bar"><div class="card-progress-fill" style="width: ${Math.min(100, pct)}%"></div></div>
                    <span>${pct > 0 ? (pct >= 100 ? '已读完' : `已读 ${pct}%`) : started ? '已开始阅读' : '未读'}</span>
                </div>
            `;

            if (mode === 'list') {
                // 列表视图
                card.innerHTML = `
                    ${delButtonHtml}
                    ${coverHtml}
                    <div class="card-meta">
                        <div class="list-row-top">
                            <h4 class="card-title">${escapeHtml(b.title)}</h4>
                            <span class="card-tag">${escapeHtml(tagLabel)}</span>
                        </div>
                        <div class="list-row-mid">
                            <span class="card-author">${escapeHtml(author)}</span>
                            <span>·</span>
                            <span>${escapeHtml(lengthLabel)}</span>
                            <span>·</span>
                            <span>${timeLabel}</span>
                        </div>
                        <div class="list-row-bottom">
                            ${progressBadgeHtml}
                        </div>
                    </div>
                `;
            } else if (mode === 'shelf') {
                // 实木层架视图
                card.innerHTML = `
                    ${delButtonHtml}
                    ${coverHtml}
                    <div class="card-meta">
                        <h4 class="card-title">${escapeHtml(b.title)}</h4>
                        <p class="card-author">${escapeHtml(author)}</p>
                    </div>
                `;
            } else {
                // 默认网格大封面视图
                card.innerHTML = `
                    ${delButtonHtml}
                    ${coverHtml}
                    <div class="card-meta">
                        <h4 class="card-title">${escapeHtml(b.title)}</h4>
                        <p class="card-author">${escapeHtml(author)}</p>
                        <div class="card-meta-bottom">
                            <span class="card-tag">${escapeHtml(tagLabel)}</span>
                            ${progressBadgeHtml}
                        </div>
                    </div>
                `;
            }

            shelfCards.set(b, {card, mode, pct, started, timeLabel, lengthLabel});
            return card;
        });

        const wanted = new Set(cards);
        for (const old of grid.querySelectorAll('.book-card-item')) {
            if (!wanted.has(old)) old.remove();
        }
        let next = grid.firstElementChild;
        for (const card of cards) {
            if (card !== next) grid.insertBefore(card, next);
            else next = next.nextElementSibling;
        }
        if (typeof filterBookshelfGrid === 'function') {
            filterBookshelfGrid();
        }
    }

    // ===== 7. 书籍与章节加载 =====
    function loadBook(bookId, chapterIndex = 0, page = 1) {
        if (state.tts && state.tts.active && typeof stopTTS === 'function') {
            stopTTS();
        }
        let book = state.books[bookId];
        if (!book && BUILTIN_BOOKS[bookId]) {
            book = BUILTIN_BOOKS[bookId];
            state.books[bookId] = book;
        }
        if (!book) {
            book = BUILTIN_BOOKS.prince;
            state.currentBookId = 'prince';
        } else {
            state.currentBookId = bookId;
        }
        const previous = state.currentBook;
        // renderChapter 可能在新目录创建前同步更新高亮。
        toc = null;
        if (previous !== book && previous?.format === 'pdf') destroyPdfBook();
        state.currentBook = book;
        if (previous !== book) {
            unloadStoredBook(previous);
            releaseDistantChapters();
        }
        if (!Array.isArray(book.chapters) || book.chapters.length === 0) {
            if (book.format === 'pdf') {
                book.chapters = [{ title: book.title || 'PDF 文档', page: 1 }];
            } else {
                book.chapters = [{ title: book.title || '正文', content: ['本书暂无章节内容'] }];
            }
        }
        state.currentChapterIndex = Math.max(0, Math.min(book.chapters.length - 1, chapterIndex));

        // 更新书籍标题
        const headerTitle = document.getElementById('reader-header-title');
        if (headerTitle) {
            headerTitle.textContent = book.title;
        }
        notifyReaderBookContext('reader');

        // 更新书架激活状态
        document.querySelectorAll('.shelf-book-item').forEach(item => {
            item.classList.toggle('active', item.dataset.book === bookId);
        });

        searchRequestSeq++;
        // 换书时重置正文搜索会话
        if (state.searchSession) {
            exitSearchSession();
        }
        const searchInput = document.getElementById('reader-inbook-search-input');
        if (searchInput) {
            searchInput.value = '';
            const clearBtn = document.getElementById('reader-inbook-search-clear');
            if (clearBtn) clearBtn.hidden = true;
            const searchBadge = document.getElementById('search-count-badge');
            if (searchBadge) {
                searchBadge.textContent = '0';
                searchBadge.hidden = true;
            }
            const resultsContainer = document.getElementById('reader-inbook-search-results');
            if (resultsContainer) {
                renderSearchEmptyState(resultsContainer, 'initial');
            }
        }

        renderChapter(state.currentChapterIndex, page);
        renderToc();
        updateBookmarkCountBadge();
        updateBookmarkButtonState();
        renderBookmarksList();
    }

    // ===== 6.8 @openpageflip 与 pageflipopen 3D 翻页引擎 =====
    // PDF 引擎只在首次打开文档时加载。旧内核可能触发 load 事件却没有成功执行脚本。
    let pageFlipOpenLoading = null;
    function ensurePageFlipOpen() {
        if (typeof window.PageFlipOpen === 'function') return Promise.resolve();
        if (pageFlipOpenLoading) return pageFlipOpenLoading;
        const compatibility = typeof Promise.withResolvers === 'function' &&
            typeof Array.prototype.at === 'function' && typeof Uint8Array.prototype.at === 'function'
            ? Promise.resolve() : import('./lib/pdf-compat.mjs?v=20261217b');
        pageFlipOpenLoading = compatibility.then(() => new Promise((resolve, reject) => {
            const script = document.createElement('script');
            const finish = error => {
                clearTimeout(timeout);
                script.onload = script.onerror = null;
                script.remove();
                if (error) reject(error);
                else resolve();
            };
            const timeout = setTimeout(() => finish(new Error('PDF 组件加载超时')), 25000);
            script.onload = () => finish(typeof window.PageFlipOpen === 'function' ? null :
                new Error('当前浏览器无法运行 PDF 组件'));
            script.onerror = () => finish(new Error('PDF 组件加载失败'));
            script.src = 'lib/pageflipopen/pageflipopen.js?v=20261217b';
            document.head.append(script);
        })).finally(() => { pageFlipOpenLoading = null; });
        return pageFlipOpenLoading;
    }

    function destroyOpenPageFlip() {
        if (state.openPageFlipInstance) {
            try {
                state.openPageFlipInstance.destroy();
            } catch (_) {}
            state.openPageFlipInstance = null;
        }
        const wrap = document.getElementById('openpageflip-wrap');
        if (wrap) wrap.hidden = true;
        const stage = document.getElementById('reader-stage');
        if (stage) stage.classList.remove('flip-3d-active');
    }

    const chapterLoads = new WeakMap();
    const cachedChapters = new Map();
    const pdfLoads = new WeakMap();
    let chapterRenderId = 0;
    let pdfRenderId = 0;

    function showReadRetry(container, message, retry) {
        if (!container) return;
        const panel = document.createElement('div');
        panel.className = 'reader-load-error';
        panel.setAttribute('role', 'status');
        const hint = document.createElement('p');
        hint.textContent = message;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = '重新读取';
        button.addEventListener('click', retry, {once: true});
        panel.append(hint, button);
        container.replaceChildren(panel);
    }

    function validChapterRow(row, book, index) {
        return row?.bookId === book.id && row.index === index &&
            (Array.isArray(row.content) || typeof row.content === 'string');
    }

    // 仅回收从分章数据库读出的副本。替换目录槽位不会修改搜索任务已拿到的章节。
    function releaseDistantChapters() {
        for (const [chapter, {book, index}] of cachedChapters) {
            if (state.activeView === 'reader' && state.currentBook === book &&
                (Math.abs(index - state.currentChapterIndex) <= 1 ||
                    (state.settings.mode === 'scroll' &&
                        (Math.abs(index - state.scrollState.maxLoadedChapter) <= 1 ||
                            Math.abs(index - state.scrollState.minLoadedChapter) <= 1)))) continue;
            if (book.chapters[index] === chapter) {
                book.chapters[index] = {title: chapter.title, page: chapter.page, _lazy: true};
            }
            cachedChapters.delete(chapter);
        }
    }

    function trimReaderMemory() {
        clearTimeout(paperAudioSuspendTimer);
        paperAudioSuspendTimer = null;
        if (paperAudioCtx && paperAudioCtx.state === 'running' && typeof paperAudioCtx.suspend === 'function') {
            paperAudioCtx.suspend().catch(() => {});
        }
        if (state.activeView === 'reader' && state.settings.mode === 'scroll' && !state.isPdfMode) {
            const contentEl = document.getElementById('reader-content');
            const readerVp = document.getElementById('reader-viewport');
            if (contentEl && readerVp) {
                pruneScrollWindow(contentEl, readerVp, 'top', 4);
                pruneScrollWindow(contentEl, readerVp, 'bottom', 4);
            }
        }
        releaseDistantChapters();
        readerWorkerClient?.releaseIdleWorker();
        state.pdfFlipInstance?.trimMemory?.();
    }

    async function ensureChapterLoaded(book, chapterIndex) {
        const chapter = book?.chapters?.[chapterIndex];
        if (!chapter || !chapter._lazy) return chapter || null;
        if (chapterLoads.has(chapter)) return chapterLoads.get(chapter);
        const task = (async () => {
            const row = await bookDb.loadChapter(book.id, chapterIndex);
            if (!validChapterRow(row, book, chapterIndex)) throw new Error('章节读取失败');
            chapter.content = row.content;
            if (row.title) chapter.title = row.title;
            delete chapter._lazy;
            cachedChapters.set(chapter, {book, index: chapterIndex});
            releaseDistantChapters();
            return chapter;
        })();
        chapterLoads.set(chapter, task);
        try { return await task; }
        finally { chapterLoads.delete(chapter); }
    }

    function prefetchNextChapter(book, nextIndex) {
        if (!book || !bookDb || document.hidden || document.documentElement.dataset.shellPaneActive === '0') return;
        const nextCh = book.chapters?.[nextIndex];
        if (!nextCh || !nextCh._lazy || Array.isArray(nextCh.content)) return;
        ensureChapterLoaded(book, nextIndex).catch(() => {});
    }

    // 逐批读取检索所需的章节。搜索不把未打开的正文挂到常驻书架对象上。
    async function searchBookBatches(book, query, isCurrent) {
        const matches = [];
        const maxMatches = 500;
        const batchSize = 12;
        const worker = await getReaderWorkerClient().catch(() => null);
        if (!isCurrent()) return null;
        const search = worker
            ? worker.searchChapters.bind(worker)
            : (await import('/lib/reader-text-engine.mjs')).searchBookChapters;
        let matchedChapters = 0;
        for (let start = 0; start < book.chapters.length; start += batchSize) {
            if (!isCurrent()) return null;
            const chapters = book.chapters.slice(start, start + batchSize);
            const missing = [];
            for (let i = 0; i < chapters.length; i++) {
                if (chapters[i]?._lazy) missing.push(start + i);
            }
            if (missing.length) {
                // 兼容旧版本缓存的单章读取接口。
                const rows = bookDb.loadChapterBatch
                    ? await bookDb.loadChapterBatch(book.id, missing)
                    : await Promise.all(missing.map(index => bookDb.loadChapter(book.id, index)));
                if (!isCurrent()) return null;
                for (let j = 0; j < missing.length; j++) {
                    const index = missing[j];
                    if (!validChapterRow(rows[j], book, index)) throw Error('章节读取失败');
                    const localIndex = index - start;
                    chapters[localIndex] = {title: rows[j].title || chapters[localIndex].title, content: rows[j].content};
                }
            }
            const result = await search(chapters, query, {maxMatches: maxMatches - matches.length});
            if (!isCurrent()) return null;
            for (const hit of result.matches) {
                const chapterIndex = start + hit.chapterIndex;
                matches.push({...hit, chapterIndex, id: `m-${chapterIndex}-${hit.indexInChapter}`,
                    chapterTitle: chapters[hit.chapterIndex].title || `第 ${chapterIndex + 1} 章`});
            }
            matchedChapters += result.matchedChapterCount;
            if (result.truncated) return {matches, matchedChapters, truncated: true};
            // Worker 不可用或整书都已在内存时，也给输入事件机会取消旧查询。
            if (!missing.length && start + batchSize < book.chapters.length) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }
        return {matches, matchedChapters, truncated: false};
    }

    function canReloadPdf(book) {
        return book._lazyPdf && typeof bookDb?.loadPdfData === 'function';
    }

    async function ensurePdfLoaded(book) {
        if (book.pdfData?.byteLength) return book.pdfData;
        if (pdfLoads.has(book)) return pdfLoads.get(book);
        const task = bookDb.loadPdfData(book.id).then(buf => {
            if (!buf?.byteLength) throw new Error('PDF 读取失败');
            return buf;
        });
        pdfLoads.set(book, task);
        try { return await task; }
        finally { pdfLoads.delete(book); }
    }

    function destroyPdfBook() {
        pdfRenderId++;
        state.pdfRenderPending = false;
        if (state.pdfFlipInstance) {
            try {
                state.pdfFlipInstance.destroy();
            } catch (_) {}
            state.pdfFlipInstance = null;
        }
        if (state.currentBook?.format === 'pdf') {
            if (state.currentBook._blobUrl) {
                try { URL.revokeObjectURL(state.currentBook._blobUrl); } catch (_) {}
                delete state.currentBook._blobUrl;
            }
            if (canReloadPdf(state.currentBook)) {
                state.currentBook.pdfData = null;
            }
        }
        state.isPdfMode = false;
        applySettings();
        const pdfWrap = document.getElementById('pdf-wrap');
        if (pdfWrap) pdfWrap.hidden = true;
        const stage = document.getElementById('reader-stage');
        if (stage) stage.classList.remove('flip-3d-active');
    }

    function paginateChapterContent(chapter, containerWidth, containerHeight, fontSize) {
        const pw = containerWidth >= 800 ? (containerWidth / 2) : containerWidth;
        const cw = Math.max(220, pw - 48);
        const ch = Math.max(280, containerHeight - 56);
        const fs = fontSize || 18;
        const lh = fs * 1.8;
        const linesPerPage = Math.max(8, Math.floor(ch / lh));
        const charsPerLine = Math.max(12, Math.floor(cw / fs));
        const charBudget = Math.max(160, Math.floor(linesPerPage * charsPerLine * 0.82));

        const rawParas = Array.isArray(chapter.content)
            ? chapter.content
            : (typeof chapter.content === 'string' ? chapter.content.split(/\r?\n+/) : []);

        const pages = [];
        let curParas = [];
        let curCharCount = 0;

        for (const p of rawParas) {
            const text = (p || '').trim();
            if (!text) continue;

            if (curCharCount + text.length <= charBudget) {
                curParas.push(text);
                curCharCount += text.length;
            } else {
                if (curParas.length > 0) {
                    pages.push(curParas);
                    curParas = [];
                    curCharCount = 0;
                }
                if (text.length > charBudget) {
                    const chunks = text.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) || [text];
                    for (const chunk of chunks) {
                        if (curCharCount + chunk.length > charBudget && curParas.length > 0) {
                            pages.push(curParas);
                            curParas = [];
                            curCharCount = 0;
                        }
                        curParas.push(chunk);
                        curCharCount += chunk.length;
                    }
                } else {
                    curParas.push(text);
                    curCharCount += text.length;
                }
            }
        }
        if (curParas.length > 0 || pages.length === 0) {
            pages.push(curParas);
        }
        return { pages, title: chapter.title || '' };
    }

    function renderOpenPageFlipBook(chapterIndex, pageTarget = 1) {
        const book = state.currentBook;
        if (!book || !book.chapters[chapterIndex]) return;

        destroyOpenPageFlip();

        const chapter = book.chapters[chapterIndex];
        const wrap = document.getElementById('openpageflip-wrap');
        const stage = document.getElementById('openpageflip-stage');
        const viewport = document.getElementById('reader-viewport');
        const pdfWrap = document.getElementById('pdf-wrap');
        const stageEl = document.getElementById('reader-stage');

        if (pdfWrap) pdfWrap.hidden = true;
        if (viewport) viewport.hidden = true;
        if (wrap) wrap.hidden = false;
        if (stageEl) stageEl.classList.add('flip-3d-active');

        if (!stage) return;
        stage.innerHTML = '';

        const stageWidth = wrap.clientWidth || window.innerWidth;
        const stageHeight = wrap.clientHeight || (window.innerHeight - 120);

        const { pages, title } = paginateChapterContent(chapter, stageWidth, stageHeight, state.settings.fontSize);
        state.totalPages = Math.max(1, pages.length);

        pages.forEach((pageParas, idx) => {
            const pageEl = document.createElement('div');
            pageEl.className = 'opf-page-card';
            pageEl.setAttribute('data-density', 'soft');
            const inner = document.createElement('div');
            inner.className = 'opf-page-inner font-' + state.settings.fontFamily;
            if (idx === 0) {
                const h2 = document.createElement('h2');
                h2.textContent = title;
                inner.appendChild(h2);
            }
            pageParas.forEach(p => {
                const pEl = document.createElement('p');
                pEl.textContent = p;
                inner.appendChild(pEl);
            });
            pageEl.appendChild(inner);
            stage.appendChild(pageEl);
        });

        let initialPage = 0;
        if (pageTarget === 'last') {
            initialPage = state.totalPages - 1;
        } else {
            initialPage = Math.max(0, Math.min(state.totalPages - 1, (Number(pageTarget) || 1) - 1));
        }

        try {
            const bookInstance = window.OpenPageFlip.createBook(stage, {
                width: Math.min(560, stageWidth),
                height: Math.min(800, stageHeight),
                size: 'stretch',
                minWidth: 260,
                maxWidth: 1600,
                cover: false,
                startPage: initialPage,
                flipDuration: 600
            });

            bookInstance.on('flip', (e) => {
                state.currentPage = (e && typeof e.page === 'number' ? e.page : 0) + 1;
                playPaperRustleSound();
                updateFooterInfo();
                updateSlider();
                saveProgress();
            });

            state.openPageFlipInstance = bookInstance;
            state.currentPage = initialPage + 1;
            updateFooterInfo();
            updateSlider();
            saveProgress();
        } catch (err) {
            console.error('@openpageflip/core failed, fallback to standard viewport:', err);
            if (wrap) wrap.hidden = true;
            if (viewport) viewport.hidden = false;
            if (stageEl) stageEl.classList.remove('flip-3d-active');
        }
    }

    function renderPdfBook(book, pageTarget = 1) {
        state.pdfRenderPending = true;
        const id = ++pdfRenderId;
        const current = () => readerSessionActive && id === pdfRenderId &&
            state.activeView === 'reader' && state.currentBook === book;
        state.isPdfMode = true;
        applySettings();
        const viewport = document.getElementById('reader-viewport');
        const opfWrap = document.getElementById('openpageflip-wrap');
        const pdfWrap = document.getElementById('pdf-wrap');
        const container = document.getElementById('pdf-flipbook-container');
        const stageEl = document.getElementById('reader-stage');

        if (viewport) viewport.hidden = true;
        if (opfWrap) opfWrap.hidden = true;
        if (pdfWrap) pdfWrap.hidden = false;
        destroyOpenPageFlip();
        if (stageEl) stageEl.classList.add('flip-3d-active');
        if (state.pdfFlipInstance) {
            try { state.pdfFlipInstance.destroy(); } catch (_) {}
            state.pdfFlipInstance = null;
        }

        if (!container) return;
        container.innerHTML = '';

        if (typeof window.PageFlipOpen !== 'function') {
            container.innerHTML = '<div style="padding: 40px; text-align: center; color: var(--r-text);">正在加载 PDF 阅读组件…</div>';
            ensurePageFlipOpen().then(
                () => { if (current()) renderPdfBook(book, pageTarget); },
                () => {
                    if (!current()) return;
                    showReadRetry(container, 'PDF 阅读组件未能启动，原文件未修改。请重试，若仍失败请更新浏览器或 Android 系统 WebView。', () => {
                        if (current()) renderPdfBook(book, pageTarget);
                    });
                }
            );
            return;
        }

        try {
            if (typeof window.PageFlipOpen.setPdfWorkerSrc === 'function') {
                window.PageFlipOpen.setPdfWorkerSrc('/pdf.worker.mjs?v=20261217b');
            }
        } catch (err) {
            console.warn('setPdfWorkerSrc error:', err);
        }

        let pdfSource = book._blobUrl || book.pdfUrl;
        const reloadable = canReloadPdf(book);
        if (!pdfSource && !book.pdfData && reloadable) {
            container.innerHTML = '<div style="padding: 60px 20px; text-align: center; color: var(--r-text);"><div style="font-size: 32px; margin-bottom: 16px;">⏳</div><div style="font-size: 16px; font-weight: 500;">正在从本机离线数据库加载 PDF 文档…</div><div style="font-size: 13px; opacity: 0.7; margin-top: 8px;">仅在打开当前 PDF 时按需读取</div></div>';
            ensurePdfLoaded(book).then(data => {
                if (!current()) return;
                book.pdfData = data;
                renderPdfBook(book, pageTarget);
            }, () => {
                if (current()) showReadRetry(container, '暂时未能读取 PDF，原文件未修改。', () => {
                    if (current()) renderPdfBook(book, pageTarget);
                });
            });
            return;
        }
        // 只有已持久化的正文才可转交给解析线程。未写入数据库的原件仍由书架保留。
        if (!pdfSource && reloadable && book.pdfData instanceof ArrayBuffer && book.pdfData.byteLength) {
            pdfSource = new Uint8Array(book.pdfData);
            book.pdfData = null;
        }
        if (!pdfSource && book.pdfData) {
            try {
                const blob = new Blob([book.pdfData], { type: 'application/pdf' });
                pdfSource = URL.createObjectURL(blob);
                book._blobUrl = pdfSource;
                if (reloadable) book.pdfData = null;
            } catch (err) {
                console.error('Blob creation error:', err);
            }
        }

        if (!pdfSource) {
            if (!state.dbLoaded) {
                container.innerHTML = '<div style="padding: 60px 20px; text-align: center; color: var(--r-text);"><div style="font-size: 32px; margin-bottom: 16px;">⏳</div><div style="font-size: 16px; font-weight: 500;">正在从本机离线数据库加载 PDF 文档…</div><div style="font-size: 13px; opacity: 0.7; margin-top: 8px;">首次读取大文件，稍候片刻即可呈现</div></div>';
            } else {
                container.innerHTML = '<div style="padding: 40px; text-align: center; color: var(--r-text);">未能读取到本地 PDF 二进制数据，请在书架重新导入。</div>';
            }
            return;
        }

        try {
            const isMobileScreen = window.innerWidth < 768;
            const pdfInstance = new window.PageFlipOpen(container, {
                source: pdfSource,
                flipDuration: readerScrollBehavior() === 'auto' ? 1 : 600,
                startPage: Number(pageTarget) || 1,
                autoLayout: true,
                singlePageMode: isMobileScreen,
                enableZoom: true,
                // 统一由阅读器处理按键，避免浏览器快捷键和抽屉输入同时触发 PDF 翻页。
                enableKeyboard: false,
                enableTouch: true,
                toolbar: true,
                onReady: () => {
                    if (!current()) return;
                    if (state.pdfFlipInstance) {
                        state.pdfRenderPending = false;
                        const badge = document.querySelector('#pdf-settings-notice .pdf-notice-badge');
                        if (badge) badge.textContent = state.pdfFlipInstance.flat ? '📑 PDF 单页阅读' : '📑 PDF 3D 翻页';
                        const total = state.pdfFlipInstance.totalPages || 1;
                        state.totalPages = total;
                        state.currentPage = state.pdfFlipInstance.currentPage || 1;
                        book.totalPages = total;
                        state.currentChapterIndex = state.currentPage - 1;
                        renderToc();
                        saveProgress();
                        updateChapterNavButtons();
                        updateFooterInfo();
                        updateSlider();
                        const headerChapter = document.getElementById('reader-header-chapter');
                        if (headerChapter) {
                            headerChapter.textContent = `${book.title} · 第 ${state.currentPage} / ${state.totalPages} 页`;
                        }
                    }
                },
                onPageChange: (pageNum) => {
                    if (!current()) return;
                    state.currentPage = pageNum;
                    if (state.pdfFlipInstance) {
                        state.totalPages = state.pdfFlipInstance.totalPages || state.totalPages;
                    }
                    state.currentChapterIndex = pageNum - 1;
                    const headerChapter = document.getElementById('reader-header-chapter');
                    if (headerChapter && book) {
                        headerChapter.textContent = `${book.title} · 第 ${pageNum} / ${state.totalPages} 页`;
                    }
                    updateChapterNavButtons();
                    highlightActiveToc();
                    updateFooterInfo();
                    updateSlider();
                    saveProgress();
                },
                onError: (err) => {
                    if (!current()) return;
                    console.error('PageFlipOpen error:', err);
                    const retryPage = state.pdfRenderPending ? pageTarget : state.currentPage;
                    state.pdfRenderPending = true;
                    state.pdfFlipInstance?.destroy();
                    state.pdfFlipInstance = null;
                    showReadRetry(container, '暂时无法打开 PDF，请确认文件完整后重试。', () => {
                        if (current()) renderPdfBook(book, retryPage);
                    });
                }
            });
            state.pdfFlipInstance = pdfInstance;
        } catch (err) {
            console.error('PageFlipOpen instantiation failed:', err);
            showReadRetry(container, 'PDF 阅读组件启动失败，请重试。', () => {
                if (current()) renderPdfBook(book, pageTarget);
            });
        }
    }

    function formatScrollChapterHtml(chapter, chapterIndex) {
        const parts = [];
        parts.push(`<section class="scroll-chapter-section" data-chapter-index="${chapterIndex}" id="scroll-chapter-${chapterIndex}">`);
        parts.push(`<h2 class="scroll-chapter-title">${escapeHtml(chapter.title)}</h2>`);
        if (Array.isArray(chapter.content)) {
            chapter.content.forEach(p => {
                const trimmed = p.trim();
                if (trimmed) parts.push(`<p>${escapeHtml(trimmed)}</p>`);
            });
        } else if (typeof chapter.content === 'string') {
            const paragraphs = chapter.content.split(/\r?\n+/);
            paragraphs.forEach(p => {
                const trimmed = p.trim();
                if (trimmed) parts.push(`<p>${escapeHtml(trimmed)}</p>`);
            });
        }
        parts.push(`</section>`);
        return parts.join('\n');
    }

    function getScrollWindowLimit() {
        return typeof navigator !== 'undefined' && Number(navigator.deviceMemory) > 0 && Number(navigator.deviceMemory) <= 4 ? 6 : 8;
    }

    function createScrollDivider(chapterIndex, title) {
        const divider = document.createElement('div');
        divider.className = 'scroll-chapter-divider';
        divider.setAttribute('data-divider-index', String(chapterIndex));
        divider.innerHTML = `
            <span class="divider-line"></span>
            <span class="divider-pill">第 ${chapterIndex + 1} 章 · ${escapeHtml(title)}</span>
            <span class="divider-line"></span>
        `;
        return divider;
    }

    function createScrollSection(chapter, chapterIndex) {
        const tempWrap = document.createElement('div');
        tempWrap.innerHTML = formatScrollChapterHtml(chapter, chapterIndex);
        return tempWrap.firstElementChild;
    }

    function sectionHasActiveSelection(sec) {
        try {
            const sel = window.getSelection ? window.getSelection() : null;
            if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
            return sel.getRangeAt(0).intersectsNode(sec);
        } catch {
            return false;
        }
    }

    // 限制长卷 DOM 中同时挂载的章节数，卸载视口外远章时同步补偿 scrollTop 保持视口稳定。
    function pruneScrollWindow(contentEl, viewport, edge = 'top', maxSections = getScrollWindowLimit()) {
        if (!contentEl || !viewport) return;
        const sections = chapterContainers(contentEl);
        const limit = Math.max(3, maxSections);
        if (sections.length <= limit) return;
        let pruned = false;

        if (edge === 'top') {
            while (sections.length > limit) {
                const firstSec = sections[0];
                const firstIdx = parseInt(firstSec.dataset?.chapterIndex, 10);
                if (Number.isNaN(firstIdx) || firstIdx >= state.currentChapterIndex - 2) break;
                if (firstSec.offsetTop + firstSec.offsetHeight >= viewport.scrollTop - 160) break;
                if (sectionHasActiveSelection(firstSec)) break;

                const prevScrollHeight = viewport.scrollHeight;
                const prevScrollTop = viewport.scrollTop;
                const prevEl = firstSec.previousElementSibling;
                if (prevEl && prevEl.classList.contains('scroll-chapter-divider')) prevEl.remove();
                const nextEl = firstSec.nextElementSibling;
                if (nextEl && nextEl.classList.contains('scroll-chapter-divider')) nextEl.remove();
                firstSec.remove();
                const delta = prevScrollHeight - viewport.scrollHeight;
                if (delta > 0) viewport.scrollTop = Math.max(0, prevScrollTop - delta);
                sections.shift();
                pruned = true;
            }
        } else {
            while (sections.length > limit) {
                const lastSec = sections[sections.length - 1];
                const lastIdx = parseInt(lastSec.dataset?.chapterIndex, 10);
                if (Number.isNaN(lastIdx) || lastIdx <= state.currentChapterIndex + 2) break;
                if (lastSec.offsetTop <= viewport.scrollTop + viewport.clientHeight + 160) break;
                if (sectionHasActiveSelection(lastSec)) break;

                const nextEl = lastSec.nextElementSibling;
                if (nextEl && nextEl.classList.contains('scroll-book-end-card')) nextEl.remove();
                const prevEl = lastSec.previousElementSibling;
                if (prevEl && prevEl.classList.contains('scroll-chapter-divider')) prevEl.remove();
                lastSec.remove();
                sections.pop();
                pruned = true;
            }
        }

        if (pruned && sections.length > 0) {
            const firstRemaining = parseInt(sections[0].dataset?.chapterIndex, 10);
            const lastRemaining = parseInt(sections[sections.length - 1].dataset?.chapterIndex, 10);
            if (!Number.isNaN(firstRemaining)) state.scrollState.minLoadedChapter = firstRemaining;
            if (!Number.isNaN(lastRemaining)) state.scrollState.maxLoadedChapter = lastRemaining;
            invalidateScrollSections();
            releaseDistantChapters();
        }
    }

    function renderChapter(chapterIndex, pageTarget = 1, layout = {}) {
        const renderId = ++chapterRenderId;
        state.chapterLayout = null;
        const stage = document.getElementById('reader-stage');
        stage?.classList.remove('waiting-for-chapter');
        state.scrollState.isAppending = false;
        state.scrollState.isPrepending = false;
        const book = state.currentBook;
        if (!book) return;

        if (book.format === 'pdf') {
            renderPdfBook(book, pageTarget);
            return;
        }

        if (!book.chapters || !book.chapters[chapterIndex]) {
            if (book.chapters && book.chapters.length > 0) {
                chapterIndex = 0;
            } else {
                return;
            }
        }

        state.currentChapterIndex = chapterIndex;
        const chapter = book.chapters[chapterIndex];

        state.chapterLayout = layout;
        const current = () => readerSessionActive && renderId === chapterRenderId &&
            state.activeView === 'reader' && state.currentBook === book && state.currentChapterIndex === chapterIndex;

        // 更新页眉章节名称
        const headerChapter = document.getElementById('reader-header-chapter');
        if (headerChapter) {
            headerChapter.textContent = chapter.title;
        }

        if (chapter._lazy && !Array.isArray(chapter.content) && typeof bookDb !== 'undefined' && bookDb) {
            destroyOpenPageFlip();
            if (state.isPdfMode) destroyPdfBook();
            stage?.classList.add('waiting-for-chapter');
            const viewport = document.getElementById('reader-viewport');
            if (viewport) { viewport.hidden = false; viewport.scrollTop = 0; }
            const content = document.getElementById('reader-content');
            if (content) {
                content.innerHTML = `<div style="padding: 60px 20px; text-align: center; color: var(--r-text); opacity: 0.75;">正在加载「${escapeHtml(chapter.title)}」…</div>`;
            }
            const resume = () => { if (current()) renderChapter(chapterIndex, pageTarget, layout); };
            ensureChapterLoaded(book, chapterIndex).then(resume, () => {
                if (current()) showReadRetry(content, '本章暂时无法读取，原书未修改。', resume);
            });
            return;
        }
        prefetchNextChapter(book, chapterIndex + 1);

        // 优先使用 @openpageflip/core 处理 3D 书卷 (curl) 模式
        if (state.settings.animMode === 'curl' && window.OpenPageFlip && typeof window.OpenPageFlip.createBook === 'function') {
            destroyPdfBook();
            state.chapterLayout = null;
            renderOpenPageFlipBook(chapterIndex, pageTarget);
            layout.locate?.();
            updateChapterNavButtons();
            highlightActiveToc();
            return;
        }

        // 默认恢复微信读书多栏分页 / 滚动视口
        destroyOpenPageFlip();
        destroyPdfBook();

        const wrap = document.getElementById('openpageflip-wrap');
        const pdfWrap = document.getElementById('pdf-wrap');
        const viewport = document.getElementById('reader-viewport');
        if (wrap) wrap.hidden = true;
        if (pdfWrap) pdfWrap.hidden = true;
        if (viewport) viewport.hidden = false;

        // 渲染正文内容
        const content = document.getElementById('reader-content');
        if (!content) return;

        const htmlParts = [];
        if (state.settings.mode === 'scroll') {
            state.scrollState = {
                minLoadedChapter: chapterIndex,
                maxLoadedChapter: chapterIndex,
                isAppending: false,
                isPrepending: false
            };
            // 整卷文档即将重建，缓存的分区顶边全部作废。
            invalidateScrollSections();
            htmlParts.push(formatScrollChapterHtml(chapter, chapterIndex));
            if (chapterIndex >= book.chapters.length - 1) {
                htmlParts.push(`
                    <div class="scroll-book-end-card">
                        <div class="end-card-icon">🎉</div>
                        <div class="end-card-title">全书已完结</div>
                        <div class="end-card-desc">恭喜你读完了整本书籍！</div>
                    </div>
                `);
            }
        } else {
            htmlParts.push(`<h2>${escapeHtml(chapter.title)}</h2>`);

            if (Array.isArray(chapter.content)) {
                chapter.content.forEach(p => {
                    const trimmed = p.trim();
                    if (trimmed) {
                        htmlParts.push(`<p>${escapeHtml(trimmed)}</p>`);
                    }
                });
            } else if (typeof chapter.content === 'string') {
                const paragraphs = chapter.content.split(/\r?\n+/);
                paragraphs.forEach(p => {
                    const trimmed = p.trim();
                    if (trimmed) {
                        htmlParts.push(`<p>${escapeHtml(trimmed)}</p>`);
                    }
                });
            }
        }

        content.innerHTML = htmlParts.join('\n');
        applyChapterHighlights();
        applySearchHighlights();
        if (state.searchSession) {
            updateSearchDock();
        }

        // 重置滚动位置 (分页模式下归零；滚动模式下交由后续精确恢复)
        if (viewport && state.settings.mode !== 'scroll') {
            viewport.scrollTop = 0;
        }

        // 排版与定位期间不保存过渡页码，也不让上一章的回调改写新章。
        requestAnimationFrame(() => {
            if (!current()) return;
            updatePaginationMetrics(false);
            if (state.settings.mode === 'scroll') {
                if (pageTarget && typeof pageTarget === 'object' && pageTarget.bookmark) {
                    scrollViewportToBookmark(pageTarget.bookmark);
                } else if (pageTarget === 'last' && viewport) {
                    viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
                } else {
                    // 滚动模式恢复章内垂直滚动位置
                    const saved = loadBookProgress(state.currentBookId);
                    if (viewport) viewport.scrollTop = 0;
                    if (saved && saved.chapterIndex === chapterIndex && viewport) {
                        if (saved.scrollAnchorVersion === 2 && Number.isFinite(saved.scrollRatio)) {
                            const section = content.querySelector('.scroll-chapter-section');
                            const ratio = Math.max(0, Math.min(1, saved.scrollRatio));
                            const offset = section && ratio > 0 ? section.offsetTop + section.offsetHeight * ratio : viewport.scrollHeight * ratio;
                            viewport.scrollTop = Math.min(Math.max(0, viewport.scrollHeight - viewport.clientHeight), offset);
                        } else if (typeof saved.scrollRatio === 'number' && saved.scrollRatio > 0) {
                            const maxScroll = viewport.scrollHeight - viewport.clientHeight;
                            viewport.scrollTop = Math.round(maxScroll * saved.scrollRatio);
                        } else if (typeof saved.scrollY === 'number' && saved.scrollY > 0) {
                            viewport.scrollTop = saved.scrollY;
                        }
                    }
                }
                updateFooterInfo();
                updateSlider();
            } else if (pageTarget && typeof pageTarget === 'object' && pageTarget.bookmark) {
                const bm = pageTarget.bookmark;
                const paras = content.querySelectorAll('p');
                if (Number.isInteger(bm.paragraphIndex) && paras[bm.paragraphIndex] && (!bm.page || bm.page === 1)) {
                    const colWidth = parseFloat(content.style.columnWidth) || viewport.clientWidth;
                    const colGap = window.innerWidth >= 900 ? 60 : 48;
                    const step = colWidth + colGap;
                    const pRect = paras[bm.paragraphIndex].getBoundingClientRect();
                    const cRect = content.getBoundingClientRect();
                    const rel = Math.max(0, pRect.left - cRect.left);
                    goToPage(step > 0 ? Math.floor(rel / step) + 1 : 1);
                } else {
                    goToPage(Number(bm.page) || 1);
                }
            } else {
                if (pageTarget === 'last') {
                    goToPage(state.totalPages);
                } else {
                    goToPage(Number(pageTarget) || 1);
                }
            }
            updateChapterNavButtons();
            highlightActiveToc();
            updateBookmarkButtonState();
            state.chapterLayout = null;
            layout.locate?.();
            if (current()) saveProgress();
        });
    }

    const TOC_GROUP_SIZE = 100;
    let toc = null;
    function renderToc() {
        // 切书或重建目录时，同步刷新该书的划线计数与列表
        updateHighlightCountBadge();
        renderHighlightsList();
        const tocList = document.getElementById('reader-toc-list');
        if (!tocList || !state.currentBook) return;

        tocList.replaceChildren();
        toc = null;
        if (state.isPdfMode && state.pdfRenderPending) return;
        const total = state.isPdfMode ? state.totalPages : state.currentBook.chapters.length;
        toc = {list: tocList, total, start: -1, active: null};
        // 短目录直接就绪。长目录只在打开抽屉时生成当前组。
        if (total <= TOC_GROUP_SIZE) renderTocGroup(0);
        else highlightActiveToc(true);
    }

    function renderTocGroup(start) {
        if (!toc || start < 0 || start >= toc.total) return;
        const {list, total} = toc;
        if (!toc.items) {
            if (total > TOC_GROUP_SIZE) {
                const select = document.createElement('select');
                select.className = 'toc-range';
                select.setAttribute('aria-label', state.isPdfMode ? '选择页码范围' : '选择章节范围');
                const unit = state.isPdfMode ? '页' : '章';
                for (let i = 0; i < total; i += TOC_GROUP_SIZE) {
                    const option = document.createElement('option');
                    option.value = String(i);
                    option.textContent = `第 ${i + 1}–${Math.min(i + TOC_GROUP_SIZE, total)} ${unit}（共 ${total} ${unit}）`;
                    select.appendChild(option);
                }
                select.addEventListener('change', () => renderTocGroup(Number(select.value)));
                list.appendChild(select);
                toc.select = select;
            }
            toc.items = document.createElement('div');
            toc.items.addEventListener('click', event => {
                const button = event.target.closest('.toc-item');
                if (!button) return;
                goToChapter(Number(button.dataset.index), 1);
                closeAllDrawers();
            });
            list.appendChild(toc.items);
        }
        if (toc.select) toc.select.value = String(start);
        const fragment = document.createDocumentFragment();
        for (let idx = start; idx < Math.min(start + TOC_GROUP_SIZE, total); idx++) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'toc-item';
            btn.dataset.index = String(idx);
            btn.textContent = state.isPdfMode ? `第 ${idx + 1} 页` :
                `${idx + 1}. ${state.currentBook.chapters[idx].title}`;
            fragment.appendChild(btn);
        }
        toc.items.replaceChildren(fragment);
        toc.start = start;
        toc.active = null;
        list.scrollTop = 0;
        markTocItem();
    }

    function markTocItem() {
        const item = toc.items.children[state.currentChapterIndex - toc.start] || null;
        if (toc.active === item) return;
        toc.active?.classList.remove('active');
        toc.active?.removeAttribute('aria-current');
        toc.active = item;
        item?.classList.add('active');
        item?.setAttribute('aria-current', state.isPdfMode ? 'page' : 'location');
    }

    function highlightActiveToc(autoScroll = false) {
        if (!toc || toc.list.hidden || document.getElementById('drawer-toc')?.hidden) return;
        const start = Math.floor(state.currentChapterIndex / TOC_GROUP_SIZE) * TOC_GROUP_SIZE;
        if (start !== toc.start) renderTocGroup(start);
        else markTocItem();
        const item = toc.active;
        if (item && autoScroll) requestAnimationFrame(() => {
            if (item === toc?.active && !item.closest('[hidden]')) item.scrollIntoView({ block: 'center', behavior: readerScrollBehavior() });
        });
    }

    function updateChapterNavButtons() {
        const prevBtn = document.getElementById('reader-prev-chapter');
        const nextBtn = document.getElementById('reader-next-chapter');
        if (state.isPdfMode) {
            if (prevBtn) {
                prevBtn.title = '上一页';
                prevBtn.textContent = '上一页';
                prevBtn.disabled = state.currentPage <= 1;
                prevBtn.style.opacity = prevBtn.disabled ? '0.45' : '1';
            }
            if (nextBtn) {
                nextBtn.title = '下一页';
                nextBtn.textContent = '下一页';
                nextBtn.disabled = state.currentPage >= state.totalPages;
                nextBtn.style.opacity = nextBtn.disabled ? '0.45' : '1';
            }
            return;
        }
        if (prevBtn) {
            prevBtn.title = '上一章';
            prevBtn.textContent = '上一章';
            prevBtn.disabled = state.currentChapterIndex <= 0;
            prevBtn.style.opacity = prevBtn.disabled ? '0.45' : '1';
        }
        if (nextBtn && state.currentBook) {
            nextBtn.title = '下一章';
            nextBtn.textContent = '下一章';
            nextBtn.disabled = state.currentChapterIndex >= state.currentBook.chapters.length - 1;
            nextBtn.style.opacity = nextBtn.disabled ? '0.45' : '1';
        }
    }


    // ===== 拟真纸张翻页声学合成 (Web Audio 程序化合成，0 音频文件，预渲染缓存 0ms 零延迟) =====
    let paperAudioCtx = null;
    let paperAudioSuspendTimer = null;
    let cachedPaperBuffer = null;

    function getOrCreatePaperBuffer(ctx) {
        if (cachedPaperBuffer) return cachedPaperBuffer;
        const sampleRate = ctx.sampleRate || 44100;
        const duration = 0.14;
        const bufferSize = Math.floor(sampleRate * duration);
        cachedPaperBuffer = ctx.createBuffer(1, bufferSize, sampleRate);
        const data = cachedPaperBuffer.getChannelData(0);

        for (let i = 0; i < bufferSize; i++) {
            const white = Math.random() * 2 - 1;
            const p = i / bufferSize;
            const env = Math.sin(p * Math.PI) * Math.exp(-p * 2.6);
            data[i] = white * env;
        }
        return cachedPaperBuffer;
    }

    function playPaperRustleSound() {
        if (!state.settings.soundEnabled) return;
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            clearTimeout(paperAudioSuspendTimer);
            paperAudioSuspendTimer = null;
            paperAudioCtx = paperAudioCtx || new AudioCtx();
            if (paperAudioCtx.state === 'suspended') {
                paperAudioCtx.resume();
            }

            const buffer = getOrCreatePaperBuffer(paperAudioCtx);
            const source = paperAudioCtx.createBufferSource();
            source.buffer = buffer;

            const filter = paperAudioCtx.createBiquadFilter();
            filter.type = 'bandpass';
            filter.frequency.setValueAtTime(2200, paperAudioCtx.currentTime);
            filter.Q.setValueAtTime(1.4, paperAudioCtx.currentTime);

            const gain = paperAudioCtx.createGain();
            gain.gain.setValueAtTime(0.001, paperAudioCtx.currentTime);
            gain.gain.linearRampToValueAtTime(0.22, paperAudioCtx.currentTime + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, paperAudioCtx.currentTime + 0.14);

            source.connect(filter);
            filter.connect(gain);
            gain.connect(paperAudioCtx.destination);

            source.start();
            const ctxRef = paperAudioCtx;
            paperAudioSuspendTimer = setTimeout(() => {
                paperAudioSuspendTimer = null;
                if (paperAudioCtx === ctxRef && ctxRef.state === 'running' && typeof ctxRef.suspend === 'function') {
                    ctxRef.suspend().catch(() => {});
                }
            }, 1500);
        } catch (_) {}
    }

    let isFlipping = false;
    let flipTimer = null;
    let flipTargetPage = 1;

    function finishOngoingFlipImmediately() {
        if (!isFlipping) return;
        clearTimeout(flipTimer);
        const viewport = document.getElementById('reader-viewport');
        const content = document.getElementById('reader-content');
        if (content && viewport) {
            content.style.transition = 'none';
            const colWidth = viewport.clientWidth;
            const colGap = window.innerWidth >= 900 ? 60 : 48;
            const step = colWidth + colGap;
            state.currentPage = flipTargetPage;
            content.style.transform = `translate3d(-${(state.currentPage - 1) * step}px, 0, 0)`;
            const curlLayer = document.getElementById('reader-curl-layer');
            if (curlLayer) {
                curlLayer.classList.remove('active');
                const curlSheet = document.getElementById('curl-sheet');
                if (curlSheet) {
                    curlSheet.style.transform = 'none';
                    curlSheet.style.transition = 'none';
                }
            }
            const coverLayer = document.getElementById('reader-cover-layer');
            if (coverLayer) coverLayer.classList.remove('active');
        }
        updateFooterInfo();
        updateSlider();
        saveProgress();
        isFlipping = false;
    }

    function executePageTurn(targetPage, direction = 'next') {
        if (state.settings.mode === 'scroll') return;
        if (isFlipping) {
            // 快速连翻优化：若上一页翻动尚未结束即连续点击或划动，立即完成上一页并衔接，杜绝手势丢帧
            finishOngoingFlipImmediately();
        }

        targetPage = Math.max(1, Math.min(state.totalPages, targetPage));
        if (targetPage === state.currentPage) return;

        const viewport = document.getElementById('reader-viewport');
        const content = document.getElementById('reader-content');
        if (!viewport || !content) {
            goToPage(targetPage);
            return;
        }

        const colWidth = viewport.clientWidth;
        const colGap = window.innerWidth >= 900 ? 60 : 48;
        const step = colWidth + colGap;
        const toOffset = (targetPage - 1) * step;

        isFlipping = true;
        flipTargetPage = targetPage;
        playPaperRustleSound();

        // 拟真书卷翻页 (Curl) - 章节级缓存优化，避免高频 DOM 克隆与长字符串对比
        if (state.settings.animMode === 'curl') {
            const curlLayer = document.getElementById('reader-curl-layer');
            const curlSheet = document.getElementById('curl-sheet');
            const curlFront = document.getElementById('curl-front');
            const curlShadow = document.getElementById('curl-shadow');

            if (curlLayer && curlSheet && curlFront && curlShadow) {
                if (state.curlSyncedChapterIndex !== state.currentChapterIndex) {
                    curlFront.innerHTML = content.innerHTML;
                    curlFront.className = 'curl-front ' + content.className;
                    state.curlSyncedChapterIndex = state.currentChapterIndex;
                }
                curlFront.style.transform = `translate3d(-${(state.currentPage - 1) * step}px, 0, 0)`;
                content.style.transition = 'none';
                content.style.transform = `translate3d(-${toOffset}px, 0, 0)`;

                curlLayer.classList.add('active');

                const isNext = direction === 'next';
                curlSheet.style.transformOrigin = 'left center';
                curlSheet.style.transform = isNext ? 'perspective(2000px) rotateY(0deg)' : 'perspective(2000px) rotateY(-180deg)';
                curlShadow.style.opacity = '0';

                requestAnimationFrame(() => {
                    curlSheet.style.transition = 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)';
                    curlSheet.style.transform = isNext ? 'perspective(2000px) rotateY(-180deg)' : 'perspective(2000px) rotateY(0deg)';
                    curlShadow.style.transition = 'opacity 0.14s ease';
                    curlShadow.style.opacity = '0.45';

                    flipTimer = setTimeout(() => {
                        curlShadow.style.opacity = '0';
                    }, 140);

                    flipTimer = setTimeout(() => {
                        curlLayer.classList.remove('active');
                        curlSheet.style.transform = 'none';
                        curlSheet.style.transition = 'none';
                        state.currentPage = targetPage;
                        updateFooterInfo();
                        updateSlider();
                        saveProgress();
                        isFlipping = false;
                    }, 290);
                });
                return;
            }
        }

        // 仿真纸张覆盖滑页 (Cover 模式) 动效
        if (state.settings.animMode === 'cover') {
            const coverLayer = document.getElementById('reader-cover-layer');
            const coverShadow = document.getElementById('cover-edge-shadow');
            if (coverLayer && coverShadow) {
                coverLayer.classList.add('active');
                const isNext = direction === 'next';
                coverShadow.style.transition = 'none';
                coverShadow.style.transform = isNext ? 'translateX(100vw)' : 'translateX(-100%)';

                content.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1)';
                content.style.transform = `translate3d(-${toOffset}px, 0, 0)`;

                requestAnimationFrame(() => {
                    coverShadow.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1)';
                    coverShadow.style.transform = isNext ? 'translateX(-100%)' : 'translateX(100vw)';

                    flipTimer = setTimeout(() => {
                        coverLayer.classList.remove('active');
                        content.style.transition = 'none';
                        state.currentPage = targetPage;
                        updateFooterInfo();
                        updateSlider();
                        saveProgress();
                        isFlipping = false;
                    }, 230);
                });
                return;
            }
        }

        // 微信读书标志性 60/120 FPS 极速平滑滑动 (GPU 硬件加速，毫秒级响应)
        content.style.transition = 'transform 0.18s cubic-bezier(0.25, 1, 0.5, 1)';
        content.style.transform = `translate3d(-${toOffset}px, 0, 0)`;

        flipTimer = setTimeout(() => {
            content.style.transition = 'none';
            state.currentPage = targetPage;
            updateFooterInfo();
            updateSlider();
            saveProgress();
            isFlipping = false;
        }, 190);
    }

    // ===== 8. 微信读书左右分页核心算法 (支持横竖屏/重排段落精确锚定) =====
    // blocks 由调用方查好传进来：这里和下面锚定回写都要用同一批段落，
    // 各自 querySelectorAll 一次等于同一次重排里多扫一遍全文档。
    function findAnchorParagraphIndex(blocks, currentOffset, step) {
        if (!blocks.length) return 0;
        let bestIndex = 0;
        let minDiff = Infinity;
        for (let i = 0; i < blocks.length; i++) {
            const diff = Math.abs(blocks[i].offsetLeft - currentOffset);
            if (diff < minDiff) {
                minDiff = diff;
                bestIndex = i;
            }
            if (blocks[i].offsetLeft > currentOffset + step * 1.5) break;
        }
        return bestIndex;
    }

    // ----- 长卷模式"当前读到第几章"的定位缓存 -----
    // 分区的 offsetTop 只在追加新章、换字号/主题、改窗口大小时才会变，所以测一次存起来复用。
    // 改之前每个 scroll 事件都 querySelectorAll 一遍再逐节读 offsetTop + offsetHeight，
    // 而同一个事件末尾 updateSlider() 又往回写样式；下一次读必然强制整卷重排，
    // 一次惯性滑动几十帧就是几十次重排，手机上表现为滚动发涩、页眉跳字慢半拍。
    const scrollSections = { tops: [], indexes: [], dirty: true };

    function invalidateScrollSections() {
        scrollSections.dirty = true;
    }

    function measureScrollSections(contentEl) {
        const nodes = contentEl.querySelectorAll('.scroll-chapter-section');
        const tops = [];
        const indexes = [];
        // 一口气读完再返回，中间不夹任何写操作，免得读写交替反复触发重排。
        for (let i = 0; i < nodes.length; i++) {
            tops.push(nodes[i].offsetTop);
            const idx = parseInt(nodes[i].getAttribute('data-chapter-index'), 10);
            indexes.push(isNaN(idx) ? i : idx);
        }
        scrollSections.tops = tops;
        scrollSections.indexes = indexes;
        scrollSections.dirty = false;
    }

    // 分区按文档顺序排列，offsetTop 单调递增，二分找最后一个 <= triggerY 的就够了。
    function findScrollSectionIndex(tops, triggerY) {
        let lo = 0;
        let hi = tops.length - 1;
        let hit = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (tops[mid] <= triggerY) {
                hit = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return hit;
    }

    // 0 宽视口自愈重测的次数上限，约半秒；再测不出宽度就说明容器真的不可见，停手。
    const MAX_ZERO_WIDTH_RETRIES = 30;
    let zeroWidthRetries = 0;

    function updatePaginationMetrics(preserveAnchor = true) {
        if (state.isPdfMode || state.openPageFlipInstance) return;
        if (state.settings.mode === 'scroll') {
            state.totalPages = 1;
            state.currentPage = 1;
            updateFooterInfo();
            updateSlider();
            return;
        }

        const viewport = document.getElementById('reader-viewport');
        const content = document.getElementById('reader-content');
        if (!viewport || !content) return;

        // 同一批段落既用来找锚点又用来回写页码，查一次就够；
        // 视口宽度也先读出来复用，别让读布局的调用散在写样式前后。
        const rawWidth = viewport.clientWidth;
        const blocks = content.querySelectorAll('p, h2, h3, blockquote');
        const oldColWidth = parseFloat(content.style.columnWidth) || rawWidth;
        const oldColGap = window.innerWidth >= 900 ? 60 : 48;
        const oldStep = oldColWidth + oldColGap;
        const oldOffset = (state.currentPage - 1) * oldStep;

        const anchorIndex = preserveAnchor ? findAnchorParagraphIndex(blocks, oldOffset, oldStep) : 0;

        const fallbackWidth = window.innerWidth >= 900 ? 820 : Math.max(260, window.innerWidth - 48);
        const colWidth = Math.max(260, rawWidth || fallbackWidth);
        const colGap = window.innerWidth >= 900 ? 60 : 48;
        const step = colWidth + colGap;

        // 计算当前章节内容在列分流下的总宽度
        content.style.columnWidth = colWidth + 'px';
        content.style.columnGap = colGap + 'px';
        const scrollWidth = content.scrollWidth;
        const calculatedPages = Math.max(1, Math.round((scrollWidth + colGap / 2) / step));

        state.totalPages = calculatedPages;

        if (rawWidth <= 0) {
            // 0 宽多半是标签页被隐藏、或视图刚切过来还没布局，下一帧重测自愈。
            // 但必须设上限：容器一直是 0 宽的话，这里会以 60Hz 强制整章重排并连带写
            // localStorage，一个静置在后台的阅读标签页就能把 CPU 和电量烧穿。
            if (zeroWidthRetries < MAX_ZERO_WIDTH_RETRIES) {
                zeroWidthRetries++;
                requestAnimationFrame(() => updatePaginationMetrics(preserveAnchor));
            }
        } else {
            zeroWidthRetries = 0;
        }

        if (preserveAnchor) {
            if (blocks[anchorIndex]) {
                const newOffset = blocks[anchorIndex].offsetLeft;
                const targetPage = Math.max(1, Math.min(calculatedPages, Math.floor((newOffset + 8) / step) + 1));
                state.currentPage = targetPage;
            } else {
                state.currentPage = Math.max(1, Math.min(calculatedPages, state.currentPage));
            }
        } else {
            if (state.currentPage > calculatedPages) state.currentPage = calculatedPages;
            if (state.currentPage < 1) state.currentPage = 1;
        }

        applyPageTransform();
        updateFooterInfo();
        updateSlider();
        saveProgress();
    }

    function applyPageTransform() {
        const content = document.getElementById('reader-content');
        const viewport = document.getElementById('reader-viewport');
        if (!content || !viewport) return;

        if (state.settings.mode === 'scroll') {
            content.style.transform = 'none';
            return;
        }

        const colWidth = viewport.clientWidth;
        const colGap = window.innerWidth >= 900 ? 60 : 48;
        const step = colWidth + colGap;
        const offset = (state.currentPage - 1) * step;

        content.style.transform = `translateX(-${offset}px)`;
    }

    function goToPage(pageNumber) {
        const targetPage = Math.max(1, Math.min(state.totalPages, pageNumber));
        if (state.isPdfMode) {
            // 只在引擎确认真实页码后才记录，双页模式的左页可能与请求值不同。
            if (!state.pdfRenderPending && state.pdfFlipInstance) {
                state.pdfFlipInstance.flipTo(targetPage);
                updateSlider();
            }
            return;
        }
        state.currentPage = targetPage;
        if (state.openPageFlipInstance) {
            state.openPageFlipInstance.turnTo(state.currentPage - 1);
            updateFooterInfo();
            updateSlider();
            saveProgress();
            return;
        }
        applyPageTransform();
        updateFooterInfo();
        updateSlider();
        saveProgress();
    }

    function readerScrollBehavior() {
        return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
    }

    function nextPage() {
        if (state.activeView !== 'reader' || state.chapterLayout || state.pdfRenderPending) return;
        if (state.settings.mode === 'scroll' && !state.isPdfMode) {
            const vp = document.getElementById('reader-viewport');
            if (vp) {
                const step = vp.clientHeight * 0.85;
                if (vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 12) {
                    if (state.currentBook && state.currentChapterIndex < state.currentBook.chapters.length - 1) {
                        goToChapter(state.currentChapterIndex + 1, 1);
                        showToast('滚动进入下一章');
                    } else {
                        showToast('已读到本书最后一页');
                    }
                } else {
                    vp.scrollBy({ top: step, behavior: readerScrollBehavior() });
                }
            }
            return;
        }
        if (state.isPdfMode && state.pdfFlipInstance) {
            state.pdfFlipInstance.next();
            return;
        }
        if (state.openPageFlipInstance) {
            if (state.currentPage < state.totalPages) {
                state.openPageFlipInstance.flipNext();
            } else {
                if (state.currentBook && state.currentChapterIndex < state.currentBook.chapters.length - 1) {
                    goToChapter(state.currentChapterIndex + 1, 1);
                    showToast('翻入下一章');
                } else {
                    showToast('已读到本书最后一页');
                }
            }
            return;
        }
        if (state.currentPage < state.totalPages) {
            executePageTurn(state.currentPage + 1, 'next');
        } else {
            // 当前章节最后一页 -> 翻入下一章第一页
            if (state.currentBook && state.currentChapterIndex < state.currentBook.chapters.length - 1) {
                goToChapter(state.currentChapterIndex + 1, 1);
                showToast('翻入下一章');
            } else {
                showToast('已读到本书最后一页');
            }
        }
    }

    function prevPage() {
        if (state.activeView !== 'reader' || state.chapterLayout || state.pdfRenderPending) return;
        if (state.settings.mode === 'scroll' && !state.isPdfMode) {
            const vp = document.getElementById('reader-viewport');
            if (vp) {
                const step = vp.clientHeight * 0.85;
                if (vp.scrollTop <= 12) {
                    if (state.currentChapterIndex > 0) {
                        goToChapter(state.currentChapterIndex - 1, 'last');
                        showToast('返回上一章');
                    } else {
                        showToast('已经是第一页了');
                    }
                } else {
                    vp.scrollBy({ top: -step, behavior: readerScrollBehavior() });
                }
            }
            return;
        }
        if (state.isPdfMode && state.pdfFlipInstance) {
            state.pdfFlipInstance.prev();
            return;
        }
        if (state.openPageFlipInstance) {
            if (state.currentPage > 1) {
                state.openPageFlipInstance.flipPrev();
            } else {
                if (state.currentChapterIndex > 0) {
                    goToChapter(state.currentChapterIndex - 1, 'last');
                    showToast('返回上一章');
                } else {
                    showToast('已经是第一页了');
                }
            }
            return;
        }
        if (state.currentPage > 1) {
            executePageTurn(state.currentPage - 1, 'prev');
        } else {
            // 当前章节第一页 -> 翻入上一章最后一页
            if (state.currentChapterIndex > 0) {
                goToChapter(state.currentChapterIndex - 1, 'last');
                showToast('返回上一章');
            } else {
                showToast('已经是第一页了');
            }
        }
    }

    function goToChapter(chapterIndex, pageTarget = 1) {
        if (!state.currentBook) return;
        if (state.isPdfMode) {
            goToPage(chapterIndex + 1);
            return;
        }
        if (chapterIndex < 0 || chapterIndex >= state.currentBook.chapters.length) return;
        renderChapter(chapterIndex, pageTarget);
    }

    function updateFooterInfo(opts = {}) {
        const footerInfo = document.getElementById('reader-footer-info');
        const footerPercent = document.getElementById('reader-footer-percent');
        if (!opts.skipBookmark) updateBookmarkButtonState();
        if (!footerInfo || !footerPercent) return;

        const isScroll = !state.isPdfMode && state.settings.mode === 'scroll';
        const scrollRatio = isScroll
            ? getChapterScrollAnchor(document.getElementById('reader-viewport')).scrollRatio : 0;
        const pct = calculateReadingProgress(
            state.currentBook, state.currentChapterIndex, state.currentPage, state.totalPages, scrollRatio, isScroll
        );
        const pctText = pct + '%';
        if (isScroll) {
            if (footerInfo.textContent !== '连续滚动模式') footerInfo.textContent = '连续滚动模式';
            if (footerPercent.textContent !== pctText) footerPercent.textContent = pctText;
        } else {
            const pageText = `第 ${state.currentPage} / ${state.totalPages} 页`;
            if (footerInfo.textContent !== pageText) footerInfo.textContent = pageText;
            if (footerPercent.textContent !== pctText) footerPercent.textContent = pctText;
        }
    }

    function updateSlider() {
        const slider = document.getElementById('reader-page-slider');
        if (!slider) return;
        if (!state.isPdfMode && state.settings.mode === 'scroll') {
            if (slider.min !== '0') slider.min = '0';
            if (slider.max !== '100') slider.max = '100';
            const vp = document.getElementById('reader-viewport');
            const totalScroll = vp ? (vp.scrollHeight - vp.clientHeight) : 0;
            const currentScroll = vp ? vp.scrollTop : 0;
            const pct = totalScroll > 0 ? Math.round((currentScroll / totalScroll) * 100) : 0;
            if (slider.value !== String(pct)) slider.value = String(pct);
            return;
        }
        const totalStr = String(state.totalPages);
        const pageStr = String(state.currentPage);
        if (slider.min !== '1') slider.min = '1';
        if (slider.max !== totalStr) slider.max = totalStr;
        if (slider.value !== pageStr) slider.value = pageStr;
    }

    // ===== 9. 本地文件解析引擎 (高性能流式逐行解析，降低超大文本内存分配) =====
    function decodeBookText(buffer) {
        const bytes = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
        if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
        if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer);
        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        } catch (_) {
            // Also covers older Chinese TXT files using GBK or GB2312.
            try { return new TextDecoder('gb18030').decode(buffer); }
            catch (_) { return new TextDecoder('utf-8').decode(buffer); }
        }
    }

    async function readDirectBookResponse(response) {
        const limit = 25 * 1024 * 1024;
        const tooLarge = () => new Error('直链导入最多支持 25 MB，请下载后从本地导入');
        if (Number(response.headers.get('content-length')) > limit) {
            await response.body?.cancel().catch(() => {});
            throw tooLarge();
        }
        if (!response.body?.getReader) {
            const buffer = await response.arrayBuffer();
            if (buffer.byteLength > limit) throw tooLarge();
            return buffer;
        }
        const stream = response.body.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const {done, value} = await stream.read();
                if (done) break;
                total += value.byteLength;
                if (total > limit) {
                    await stream.cancel().catch(() => {});
                    throw tooLarge();
                }
                chunks.push(value);
            }
        } finally {
            stream.releaseLock();
        }
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return bytes.buffer;
    }

    function parseUploadedFile(fileName, rawText) {
        const cleanName = fileName.replace(/\.[^/.]+$/, '').trim() || '本地导入书籍';
        const chapters = [];
        let currentChapter = null;

        // 常见章节标题正则 (支持第X章/节/回/部/卷、Chapter X、Markdown # 标题)
        const chapterRegex = /^\s*(?:第[0-9一二三四五六七八九十百千]+[章回卷节篇部]|Chapter\s+\d+|#{1,3}\s+)(.*)$/i;

        let start = 0;
        const len = rawText.length;

        while (start < len) {
            let end = rawText.indexOf('\n', start);
            if (end === -1) end = len;
            let line = rawText.slice(start, end);
            if (line.endsWith('\r')) line = line.slice(0, -1);
            start = end + 1;

            const trimmed = line.trim();
            if (!trimmed) continue;

            const match = trimmed.match(chapterRegex);
            if (match && trimmed.length < 50) {
                if (currentChapter && currentChapter.content.length > 0) {
                    chapters.push(currentChapter);
                }
                const chTitle = trimmed.replace(/^#{1,3}\s*/, '');
                currentChapter = {
                    title: chTitle,
                    content: []
                };
            } else {
                if (!currentChapter) {
                    currentChapter = {
                        title: '前言与开篇',
                        content: []
                    };
                }
                currentChapter.content.push(trimmed);
            }
        }

        if (currentChapter && currentChapter.content.length > 0) {
            chapters.push(currentChapter);
        }

        // 如果未识别出任何章节标记（如纯文本散文），按段落或字数均匀分块
        if (chapters.length === 0 || (chapters.length === 1 && chapters[0].content.length > 80)) {
            const allParas = chapters.length === 1 ? chapters[0].content : [];
            const CHUNK_SIZE = 40;
            const chunkedChapters = [];
            for (let i = 0; i < allParas.length; i += CHUNK_SIZE) {
                const chunk = allParas.slice(i, i + CHUNK_SIZE);
                chunkedChapters.push({
                    title: `第 ${Math.floor(i / CHUNK_SIZE) + 1} 部分`,
                    content: chunk
                });
            }
            return {
                id: 'custom_' + Date.now(),
                title: cleanName,
                author: '本地导入',
                coverEmoji: '📄',
                description: `本地离线导入书籍 · 全 ${chunkedChapters.length} 章节 · 本地持久化`,
                chapters: chunkedChapters.length > 0 ? chunkedChapters : [{ title: '正文', content: ['文件内容为空'] }]
            };
        }

        return {
            id: 'custom_' + Date.now(),
            title: cleanName,
            author: '本地导入',
            coverEmoji: '📄',
            description: `本地离线导入书籍 · 全 ${chapters.length} 章节 · 本地持久化`,
            chapters
        };
    }


    // ===== 9.5 精选公版典藏书目元数据 =====
    const CURATED_OPEN_BOOKS = (window.ReaderBooks && window.ReaderBooks.CURATED_OPEN_BOOKS) || [];

    // ===== 9.5 书架控制矩阵 (搜索/排序/多视图切换/在线搜书) =====
    function initShelfControls() {
        const searchInput = document.getElementById('shelf-search-input');
        const clearBtn = document.getElementById('shelf-search-clear');
        const grid = document.getElementById('shelf-books-grid');

        const performSearch = () => {
            if (!searchInput || !grid) return;
            const query = searchInput.value.trim().toLowerCase();
            if (clearBtn) clearBtn.hidden = !query;

            const cards = grid.querySelectorAll('.book-card-item');
            let matchCount = 0;

            cards.forEach(card => {
                const hidden = Boolean(query) && !(card.dataset.search || '').includes(query);
                if (card.hidden !== hidden) card.hidden = hidden;
                if (!hidden) matchCount++;
            });

            let emptyTip = document.getElementById('shelf-search-empty');
            if (!emptyTip) {
                emptyTip = document.createElement('div');
                emptyTip.id = 'shelf-search-empty';
                emptyTip.className = 'shelf-search-empty';
                emptyTip.innerHTML = '<span>🔍</span><p>没有找到匹配的书籍</p>';
                grid.appendChild(emptyTip);
            }
            emptyTip.hidden = matchCount > 0 || !query;
        };
        filterBookshelfGrid = performSearch;

        if (searchInput) {
            searchInput.addEventListener('input', performSearch);
        }
        if (clearBtn) {
            clearBtn.addEventListener('click', () => {
                searchInput.value = '';
                performSearch();
                searchInput.focus();
            });
        }

        // 排序方式下拉选框切换
        const sortSelect = document.getElementById('shelf-sort-select');
        if (sortSelect) {
            sortSelect.value = state.shelfSortBy || 'recent';
            sortSelect.addEventListener('change', (e) => {
                state.shelfSortBy = e.target.value;
                try {
                    readerStorage.setItem(STORAGE_KEY_SHELF_SORT, state.shelfSortBy);
                } catch (_) {}
                renderBookshelfGrid();
                const sortDesc = {
                    recent: '⏱️ 按最近阅读排序',
                    progress: '📊 按阅读进度排序',
                    date: '📅 按添加时间排序',
                    title: '🔤 按书名字母排序'
                };
                showToast(sortDesc[state.shelfSortBy] || '已更新排序');
            });
        }

        // 视图切换胶囊按钮 (网格 / 列表 / 实木层架)
        const views = [...document.querySelectorAll('#shelf-view-switcher .view-switch-btn')];
        views.forEach((btn, index) => {
            btn.addEventListener('keydown', event => {
                if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
                const previous = (index + views.length - 1) % views.length;
                const next = (index + 1) % views.length;
                const targets = {Home:0, End:views.length-1, ArrowLeft:previous, ArrowUp:previous, ArrowRight:next, ArrowDown:next};
                if (!Object.hasOwn(targets, event.key)) return;
                event.preventDefault();
                const target = views[targets[event.key]];
                target.focus({preventScroll:true});
                target.click();
            });
            btn.addEventListener('click', () => {
                const mode = btn.dataset.mode;
                if (mode && ['grid', 'list', 'shelf'].includes(mode)) {
                    state.shelfViewMode = mode;
                    try {
                        readerStorage.setItem(STORAGE_KEY_SHELF_VIEW, state.shelfViewMode);
                    } catch (_) {}
                    renderBookshelfGrid();
                    const viewDesc = {
                        grid: '📱 已切换为微信读书大封面网格',
                        list: '📑 已切换为详细列表视图',
                        shelf: '🪵 已切换为实木书房层架视图'
                    };
                    showToast(viewDesc[mode] || '已切换视图');
                }
            });
        });

        // 在线找书入口按钮
        const onlineBtn = document.getElementById('shelf-btn-online-search');
        if (onlineBtn) {
            onlineBtn.addEventListener('click', () => {
                openDrawer('drawer-online-search', onlineBtn);
                const resultsContainer = document.getElementById('online-search-results');
                const classicsTab = document.getElementById('tab-online-classics');
                if (resultsContainer && !resultsContainer.firstElementChild && classicsTab?.getAttribute('aria-selected') === 'true') {
                    const searchInputEl = document.getElementById('online-book-search-input');
                    const q = searchInputEl ? searchInputEl.value.trim() : '';
                    if (window._renderOnlineClassics) window._renderOnlineClassics(q);
                }
            });
        }
    }

    const loadLearningBackup = () => import('./lib/study-backup.mjs?v=20261229a');
    const loadReaderBackup = () => import('./lib/reader-backup.mjs');
    const loadBookSoundscape = () => import('./lib/book-soundscape.mjs?v=20261218a');
    // ===== 9.6 在线开源书库搜索与一键导入 =====
    function initOnlineBookSearch() {
        const drawer = document.getElementById('drawer-online-search');
        const closeBtn = document.getElementById('close-online-search');
        const searchInput = document.getElementById('online-book-search-input');
        const searchBtn = document.getElementById('online-book-search-btn');
        const resultsContainer = document.getElementById('online-search-results');
        const urlPanel = document.getElementById('online-url-import-panel');
        const customUrlInput = document.getElementById('online-custom-url-input');
        const customTitleInput = document.getElementById('online-custom-title-input');
        const customFetchBtn = document.getElementById('online-custom-fetch-btn');
        const customCancelBtn = document.getElementById('online-custom-cancel-btn');

        let currentTab = 'classics'; // 'classics' | 'openlibrary' | 'url'

        if (closeBtn) {
            closeBtn.addEventListener('click', () => closeDrawer('drawer-online-search'));
        }

        // 暴露渲染公版典藏方法供在线搜书入口唤起
        window._renderOnlineClassics = renderOnlineClassicsList;

        // 切换搜索源标签
        const tabs = [
            document.getElementById('tab-online-classics'),
            document.getElementById('tab-online-gutenberg'),
            document.getElementById('tab-online-sources'),
            document.getElementById('tab-online-openlibrary'),
            document.getElementById('tab-online-url')
        ];

        tabs.forEach(tab => {
            if (!tab) return;
            tab.addEventListener('click', () => {
                tabs.forEach(t => {
                    if (t) {
                        t.classList.toggle('active', t === tab);
                        t.setAttribute('aria-selected', String(t === tab));
                    }
                });
                currentTab = tab.dataset.tab;
                if (urlPanel) urlPanel.hidden = currentTab !== 'url';
                if (currentTab === 'url') {
                    if (resultsContainer) resultsContainer.innerHTML = '';
                } else if (currentTab === 'classics') {
                    const q = searchInput ? searchInput.value.trim() : '';
                    renderOnlineClassicsList(q);
                } else if (currentTab === 'gutenberg') {
                    const q = searchInput ? searchInput.value.trim() : '';
                    if (q) {
                        performGutenbergSearch(q);
                    } else {
                        renderGutenbergPrompt();
                    }
                } else if (currentTab === 'sources') {
                    renderSourcesGuide();
                } else if (currentTab === 'openlibrary') {
                    const q = searchInput ? searchInput.value.trim() : '';
                    if (q) {
                        performOpenLibrarySearch(q);
                    } else {
                        renderOpenLibraryPrompt();
                    }
                }
            });
        });

        // 搜索触发
        const triggerSearch = () => {
            const query = searchInput ? searchInput.value.trim() : '';
            if (currentTab === 'classics') {
                renderOnlineClassicsList(query);
            } else if (currentTab === 'gutenberg') {
                if (!query) {
                    renderGutenbergPrompt();
                    return;
                }
                performGutenbergSearch(query);
            } else if (currentTab === 'sources') {
                renderSourcesGuide();
            } else if (currentTab === 'openlibrary') {
                if (!query) {
                    showToast('请输入要搜索的书名或作者');
                    return;
                }
                performOpenLibrarySearch(query);
            }
        };

        if (searchBtn) searchBtn.addEventListener('click', triggerSearch);
        if (searchInput) {
            searchInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') triggerSearch();
            });
        }

        // 渲染精选公版典藏列表
        function renderOnlineClassicsList(keyword) {
            if (!resultsContainer) return;
            const kw = (keyword || '').toLowerCase();
            const list = CURATED_OPEN_BOOKS.filter(b => {
                if (!kw) return true;
                return b.title.toLowerCase().includes(kw) ||
                       b.author.toLowerCase().includes(kw) ||
                       (b.description && b.description.toLowerCase().includes(kw));
            });

            if (list.length === 0) {
                resultsContainer.innerHTML = '<div class="online-empty-tip">未找到匹配的节选。可切换到 Open Library 查询书目。</div>';
                return;
            }

            resultsContainer.innerHTML = '';
            list.forEach(b => {
                const alreadyOnShelf = Boolean(state.books[b.id]);
                const theme = b.coverTheme || getCoverThemeByTitle(b.title);
                const card = document.createElement('div');
                card.className = 'online-book-card';
                card.innerHTML = `
                    <div class="card-cover-wrap cover-style-${escapeHtml(theme)}" style="width: 50px; height: 70px; border-radius: 4px;">
                        <div class="card-cover-generated" style="padding: 4px;">
                            <div class="cover-gen-frame" style="padding: 4px;">
                                <div class="cover-gen-title" style="font-size: 10px;">${escapeHtml(b.title)}</div>
                            </div>
                        </div>
                        <div class="card-cover-spine"></div>
                    </div>
                    <div class="online-card-info">
                        <h4 class="online-card-title">${escapeHtml(b.title)}（节选）</h4>
                        <span class="online-card-author">${escapeHtml(b.author)} · 本站收录 ${b.chapters.length} 节</span>
                        <p class="online-card-desc">${escapeHtml(b.description || '')}</p>
                        <button type="button" class="online-card-import-btn" data-book-id="${escapeHtml(b.id)}">
                            ${alreadyOnShelf ? '✓ 已保存节选' : '保存节选'}
                        </button>
                    </div>
                `;
                const importBtn = card.querySelector('.online-card-import-btn');
                if (importBtn) {
                    if (alreadyOnShelf) importBtn.disabled = true;
                    importBtn.addEventListener('click', async () => {
                        importBtn.disabled = true;
                        const saved = await importCuratedBook(b);
                        importBtn.textContent = saved ? '✓ 已保存节选' : '重试保存节选';
                        importBtn.disabled = saved;
                    });
                }
                resultsContainer.appendChild(card);
            });
        }

        // 导入精选公版书
        async function importCuratedBook(curatedBook) {
            const bookToSave = labelShelfEdition({
                id: curatedBook.id,
                title: curatedBook.title,
                author: curatedBook.author,
                tag: curatedBook.tag,
                coverTheme: curatedBook.coverTheme,
                description: curatedBook.description,
                chapters: curatedBook.chapters,
                addedAt: Date.now()
            });
            const saved = await saveOnlineBook(bookToSave);
            if (saved) {
                refreshBookshelf();
            }
            showToast(saved ? '节选已保存到书架。' : '节选未能保存，请检查本机存储后重试。');
            return saved;
        }

        // 渲染古登堡计划提示与推荐搜索词
        function renderGutenbergPrompt() {
            if (!resultsContainer) return;
            resultsContainer.innerHTML = `
                <div class="online-empty-tip">
                    <p style="font-size: 14.5px; font-weight: 600; margin-bottom: 6px;">📜 古登堡计划 (Project Gutenberg)</p>
                    <p style="color: var(--r-text-muted); font-size: 12.5px; line-height: 1.5;">搜索古登堡计划的书目。条目提供纯文本且可以下载时，可将正文导入书架。</p>
                    <div style="margin-top: 14px; text-align: left;">
                        <span style="font-size: 12px; font-weight: 600; color: var(--r-text);">🔥 热门中文与世界经典推荐（点击即搜）：</span>
                        <div class="online-chip-group">
                            <button type="button" class="online-chip" data-q="聊斋志异">聊斋志异</button>
                            <button type="button" class="online-chip" data-q="封神演义">封神演义</button>
                            <button type="button" class="online-chip" data-q="道德经">道德经</button>
                            <button type="button" class="online-chip" data-q="资治通鉴">资治通鉴</button>
                            <button type="button" class="online-chip" data-q="Alice in Wonderland">爱丽丝梦游仙境</button>
                            <button type="button" class="online-chip" data-q="Sherlock Holmes">福尔摩斯探案</button>
                            <button type="button" class="online-chip" data-q="Pride and Prejudice">傲慢与偏见</button>
                            <button type="button" class="online-chip" data-q="The Little Prince">小王子</button>
                        </div>
                    </div>
                </div>
            `;
            resultsContainer.querySelectorAll('.online-chip').forEach(chip => {
                chip.addEventListener('click', () => {
                    const q = chip.dataset.q;
                    if (searchInput) searchInput.value = q;
                    performGutenbergSearch(q);
                });
            });
        }

        // 请求 Gutendex API (Gutenberg REST API) 检索
        async function performGutenbergSearch(query) {
            if (!resultsContainer) return;
            resultsContainer.innerHTML = '<div class="online-loading-spinner">⏳ 正在从古登堡全球书库检索，请稍候…</div>';

            try {
                const url = `https://gutendex.com/books/?search=${encodeURIComponent(query)}`;
                const res = await fetch(url);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const books = (data && data.results) ? data.results : [];

                if (books.length === 0) {
                    resultsContainer.innerHTML = '<div class="online-empty-tip">未在古登堡书库找到匹配书籍，请尝试更换关键词或在「开源小说书源导航」中查找</div>';
                    return;
                }

                resultsContainer.innerHTML = '';
                books.slice(0, 15).forEach((item) => {
                    const title = item.title || 'Untitled';
                    const author = (item.authors && item.authors.length) ? item.authors.map(a => a.name.split(',').reverse().join(' ').trim()).join(', ') : '佚名';
                    const coverUrl = item.formats ? (item.formats['image/jpeg'] || '') : '';
                    const textUrl = item.formats ? (item.formats['text/plain; charset=utf-8'] || item.formats['text/plain'] || item.formats['text/plain; charset=us-ascii'] || '') : '';
                    const downloads = item.download_count ? ` · ⬇️ ${item.download_count}次下载` : '';
                    const theme = getCoverThemeByTitle(title);
                    const bookId = 'gb_' + item.id;
                    const alreadyOnShelf = Boolean(state.books[bookId]) && !isGutenbergArchive(state.books[bookId]);

                    const card = document.createElement('div');
                    card.className = 'online-book-card';
                    card.innerHTML = `
                        <div class="card-cover-wrap cover-style-${escapeHtml(theme)}" style="width: 50px; height: 70px; border-radius: 4px;">
                            ${coverUrl ? `<img src="${escapeHtml(coverUrl)}" class="online-card-cover" alt="${escapeHtml(title)}" loading="lazy">` : `
                                <div class="card-cover-generated" style="padding: 4px;">
                                    <div class="cover-gen-frame" style="padding: 4px;">
                                        <div class="cover-gen-title" style="font-size: 9.5px;">${escapeHtml(title)}</div>
                                    </div>
                                </div>
                            `}
                            <div class="card-cover-spine"></div>
                        </div>
                        <div class="online-card-info">
                            <h4 class="online-card-title">${escapeHtml(title)}</h4>
                            <span class="online-card-author">${escapeHtml(author)}${downloads}</span>
                            <p class="online-card-desc">${textUrl ? '来源：古登堡计划。正文加载成功后才加入书架。' : '该条目没有可导入的纯文本。'}</p>
                            ${Number.isSafeInteger(item.id) && item.id > 0 ? `<a href="https://www.gutenberg.org/ebooks/${item.id}" target="_blank" rel="noopener noreferrer">查看原站 ↗</a>` : ''}
                            <button type="button" class="online-card-import-btn" data-book-id="${escapeHtml(bookId)}">
                                ${alreadyOnShelf ? '✓ 正文已在书架中' : (textUrl ? '导入正文' : '暂无纯文本')}
                            </button>
                        </div>
                    `;

                    const importBtn = card.querySelector('.online-card-import-btn');
                    if (importBtn) {
                        if (alreadyOnShelf || !textUrl) importBtn.disabled = true;
                        importBtn.addEventListener('click', async () => {
                            if (importBtn.disabled) return;
                            importBtn.disabled = true;
                            importBtn.textContent = '正在下载正文…';
                            try {
                                const textRes = await fetch(textUrl);
                                if (!textRes.ok) throw new Error('Download failed');
                                const rawText = await textRes.text();
                                const type = textRes.headers?.get('content-type') || '';
                                if (!rawText.trim() || type.includes('text/html') || /^\s*<(?:!doctype\s+html|html\b)/i.test(rawText)) {
                                    throw new Error('No book text');
                                }
                                const chapters = parseUploadedFile(title, rawText).chapters;
                                if (!chapters.length) throw new Error('Empty book');
                                const newBook = {
                                    id: bookId,
                                    title: title,
                                    author: author,
                                    coverUrl: coverUrl,
                                    coverTheme: theme,
                                    tag: '古登堡公版',
                                    addedAt: Date.now(),
                                    chapters: chapters
                                };
                                if (!await saveOnlineBook(newBook)) {
                                    showToast('正文已下载，但未能保存到本机。请检查存储空间。');
                                    importBtn.textContent = '重试导入';
                                    importBtn.disabled = false;
                                    return;
                                }
                                refreshBookshelf();
                                showToast(`正文已保存（${chapters.length} 节）。`);
                                importBtn.textContent = '✓ 正文已在书架中';
                            } catch (err) {
                                console.error('Gutenberg fetch error:', err);
                                showToast('没有取到正文。可重试，或打开原站下载后导入。');
                                importBtn.textContent = '重试导入';
                                importBtn.disabled = false;
                            }
                        });
                    }
                    resultsContainer.appendChild(card);
                });
            } catch (err) {
                console.error('Gutenberg search error:', err);
                resultsContainer.innerHTML = '<div class="online-empty-tip">暂时无法搜索古登堡书库。可重试，或切换到「名著节选」。</div>';
            }
        }

        // 渲染开源小说书源与检索平台导航
        function renderSourcesGuide() {
            if (!resultsContainer) return;
            const sources = [
                {
                    name: '鸠摩搜书 (Jiumo Search)',
                    badge: '国内知名 · 网盘聚合',
                    desc: '国内使用最广泛的高效电子书检索工具，毫秒级聚合百度网盘、阿里云盘与公版电子书资源，支持 txt、pdf 直接下载。',
                    url: 'https://www.jiumodiary.com'
                },
                {
                    name: '苦瓜书盘 (KugaBook)',
                    badge: '无广免注 · 6万+开源小说',
                    desc: '优质电子书分享平台，专注高品质 6寸 原生排版电子书与网文、经典小说，支持直接下载 TXT 并拖入本站书架。',
                    url: 'https://www.kgbook.com'
                },
                {
                    name: '书格数字图书馆 (Shuge)',
                    badge: '高清古籍 · 开放数字化',
                    desc: '自由开放的在线古籍图书馆，致力于开放式分享公版古籍、善本名画与历史文学文献，包含丰富高清 PDF 图书。',
                    url: 'https://shuge.org'
                },
                {
                    name: '周读 (Zhoudou)',
                    badge: '文学社科 · 免费好书',
                    desc: '提供高质量的免费中外文学、哲学、社科开源书籍下载与在线检索，纯粹无干扰。',
                    url: 'https://www.iread.cc'
                },
                {
                    name: '开源笔趣阁小说检索',
                    badge: '海量网络小说 · 直链导入',
                    desc: '支持通过开源小说站查找热门网络长篇小说，直接复制单本章节文本或直链，通过右侧「🔗 直链导入」秒级存入个人书房！',
                    url: 'https://www.biquge.tv'
                }
            ];

            resultsContainer.innerHTML = `
                <div style="margin-bottom: 8px;">
                    <p style="font-size: 13px; color: var(--r-text); font-weight: 600; margin: 0 0 4px 0;">🧭 精选开源找书导航平台</p>
                    <p style="font-size: 12px; color: var(--r-text-muted); margin: 0;">点击「前往找书」即可在心仪书库检索，下载 <code>.txt</code> 或 <code>.pdf</code> 后直接拖入书架或粘贴直链阅读！</p>
                </div>
            `;

            sources.forEach(s => {
                const card = document.createElement('div');
                card.className = 'online-source-card';
                card.innerHTML = `
                    <div class="online-source-header">
                        <span class="online-source-name">${escapeHtml(s.name)}</span>
                        <span class="online-source-badge">${escapeHtml(s.badge)}</span>
                    </div>
                    <p class="online-source-desc">${escapeHtml(s.desc)}</p>
                    <div class="online-source-actions">
                        <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer" class="online-source-btn primary">
                            <span>🚀 前往找书</span>
                        </a>
                        <button type="button" class="online-source-btn btn-copy-source-url" data-url="${escapeHtml(s.url)}">
                            <span>📋 复制网址</span>
                        </button>
                    </div>
                `;
                const copyBtn = card.querySelector('.btn-copy-source-url');
                if (copyBtn) {
                    copyBtn.addEventListener('click', () => {
                        if (navigator.clipboard && navigator.clipboard.writeText) {
                            navigator.clipboard.writeText(s.url).then(() => {
                                showToast('📋 网址已复制到剪贴板！');
                            }).catch(() => {
                                showToast(`网址: ${s.url}`, 4000);
                            });
                        } else {
                            showToast(`网址: ${s.url}`, 4000);
                        }
                    });
                }
                resultsContainer.appendChild(card);
            });
        }

        // 渲染 Open Library 提示
        function renderOpenLibraryPrompt() {
            if (!resultsContainer) return;
            resultsContainer.innerHTML = `
                <div class="online-empty-tip">
                    <p style="font-size: 14px; margin-bottom: 6px;">查询 Open Library 的书目和出版信息</p>
                    <p style="color: var(--r-text-muted);">请输入英文或中文书名搜索，如: <em>Little Prince</em>, <em>Hamlet</em>, <em>Three Kingdoms</em></p>
                </div>
            `;
        }

        // 请求 Open Library API 检索
        async function performOpenLibrarySearch(query) {
            if (!resultsContainer) return;
            resultsContainer.innerHTML = '<div class="online-loading-spinner">⏳ 正在从 Open Library 检索全球书库，请稍候…</div>';

            try {
                const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=10`;
                const res = await fetch(url);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const docs = (data && data.docs) ? data.docs : [];

                if (docs.length === 0) {
                    resultsContainer.innerHTML = '<div class="online-empty-tip">未在 Open Library 找到相关书籍，请尝试更换关键词</div>';
                    return;
                }

                resultsContainer.innerHTML = '';
                docs.forEach((item, idx) => {
                    const title = item.title || 'Untitled';
                    const author = Array.isArray(item.author_name) ? item.author_name.join(', ') : (item.author_name || 'Unknown Author');
                    const year = item.first_publish_year ? `${item.first_publish_year}年` : '未知年份';
                    const coverUrl = item.cover_i ? `https://covers.openlibrary.org/b/id/${item.cover_i}-M.jpg` : '';
                    const theme = getCoverThemeByTitle(title);
                    const sourcePath = /^\/works\/OL\d+W$/.test(item.key) ? item.key :
                        /^OL\d+M$/.test(item.cover_edition_key) ? '/books/' + item.cover_edition_key : '';
                    const bookId = 'ol_' + (sourcePath ? sourcePath.replace(/\//g, '_') : Date.now() + '_' + idx);
                    const alreadyOnShelf = Boolean(state.books[bookId]);

                    const card = document.createElement('div');
                    card.className = 'online-book-card';
                    card.innerHTML = `
                        <div class="card-cover-wrap cover-style-${escapeHtml(theme)}" style="width: 50px; height: 70px; border-radius: 4px;">
                            ${coverUrl ? `<img src="${escapeHtml(coverUrl)}" class="online-card-cover" alt="${escapeHtml(title)}" loading="lazy">` : `
                                <div class="card-cover-generated" style="padding: 4px;">
                                    <div class="cover-gen-frame" style="padding: 4px;">
                                        <div class="cover-gen-title" style="font-size: 9.5px;">${escapeHtml(title)}</div>
                                    </div>
                                </div>
                            `}
                            <div class="card-cover-spine"></div>
                        </div>
                        <div class="online-card-info">
                            <h4 class="online-card-title">${escapeHtml(title)}</h4>
                            <span class="online-card-author">${escapeHtml(author)} · ${escapeHtml(year)}</span>
                            <p class="online-card-desc">本站可保存书名、作者和出版信息。正文可用性请在原站查看。</p>
                            ${sourcePath ? `<a href="https://openlibrary.org${sourcePath}" target="_blank" rel="noopener noreferrer">查看原站 ↗</a>` : ''}
                            <button type="button" class="online-card-import-btn">
                                ${alreadyOnShelf ? '✓ 已保存书目' : '保存书目'}
                            </button>
                        </div>
                    `;

                    const importBtn = card.querySelector('.online-card-import-btn');
                    if (importBtn) {
                        if (alreadyOnShelf) importBtn.disabled = true;
                        importBtn.addEventListener('click', async () => {
                            if (importBtn.disabled) return;
                            importBtn.disabled = true;
                            importBtn.textContent = '正在保存书目…';
                            const newBook = labelShelfEdition({
                                id: bookId,
                                title: title,
                                author: author,
                                coverUrl: coverUrl,
                                coverTheme: theme,
                                tag: 'Open Library',
                                addedAt: Date.now(),
                                chapters: [
                                    {
                                        title: '书目资料',
                                        content: [
                                            `《${title}》由 ${author} 创作，首次出版于 ${year}。`,
                                            '本站保存了 Open Library 的书目资料。这条记录没有正文。'
                                        ]
                                    }
                                ]
                            });
                            const saved = await saveOnlineBook(newBook);
                            if (saved) {
                                refreshBookshelf();
                            }
                            showToast(saved ? '书目已保存。' : '书目未能保存，请检查本机存储后重试。');
                            importBtn.textContent = saved ? '✓ 已保存书目' : '重试保存书目';
                            importBtn.disabled = saved;
                        });
                    }

                    resultsContainer.appendChild(card);
                });
            } catch (err) {
                resultsContainer.innerHTML = `<div class="online-empty-tip">网络连接受限或 Open Library 响应异常：${escapeHtml(err.message)}</div>`;
            }
        }

        // 自定义直链导入逻辑
        if (customFetchBtn) {
            let download;
            customCancelBtn?.addEventListener('click', () => download?.abort());
            customFetchBtn.addEventListener('click', async () => {
                if (customFetchBtn.disabled) return;
                const url = customUrlInput ? customUrlInput.value.trim() : '';
                const customTitle = customTitleInput ? customTitleInput.value.trim() : '';
                if (!url) {
                    showToast('请输入有效的网络电子书直链地址');
                    return;
                }
                customFetchBtn.disabled = true;
                customFetchBtn.textContent = '⏳ 正在抓取网络数据…';
                if (customCancelBtn) customCancelBtn.hidden = false;
                download = new AbortController();
                let timedOut = false;
                const deadline = setTimeout(() => {
                    timedOut = true;
                    download.abort();
                }, 45000);

                try {
                    const source = new URL(url);
                    if (!['https:', 'http:'].includes(source.protocol)) throw new Error('请选择 HTTP 或 HTTPS 文件链接');
                    const res = await fetch(source.href, {signal: download.signal});
                    if (!res.ok) throw new Error(`HTTP 状态异常 ${res.status}`);
                    const contentType = (res.headers.get('content-type') || '').toLowerCase();
                    if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
                        throw new Error('链接返回的是网页，请复制 TXT 或 PDF 文件的下载直链');
                    }
                    const isPdf = source.pathname.toLowerCase().endsWith('.pdf') || contentType.includes('application/pdf');
                    const buffer = await readDirectBookResponse(res);
                    if (download.signal.aborted) throw new Error('Download aborted');
                    clearTimeout(deadline);
                    if (customCancelBtn) customCancelBtn.hidden = true;
                    customFetchBtn.textContent = '正在保存到本机…';

                    let bookTitle = customTitle;
                    if (!bookTitle) {
                        try {
                            bookTitle = decodeURIComponent(source.pathname.split('/').pop()).replace(/\.(?:txt|md|pdf)$/i, '').trim() || '网络导入书籍';
                        } catch (_) {
                            bookTitle = '网络导入书籍';
                        }
                    }

                    let book;
                    if (isPdf) {
                        const header = String.fromCharCode(...new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 5)));
                        if (header !== '%PDF-') throw new Error('返回的文件缺少有效的 PDF 文件头');
                        book = {
                            id: 'pdf_url_' + Date.now(),
                            title: bookTitle,
                            author: '网络直链导入',
                            coverEmoji: '📑',
                            format: 'pdf',
                            pdfData: buffer,
                            chapters: [{ title: '完整 PDF 画册文档', content: ['在线 PDF 已加载至本地内存'] }],
                            addedAt: Date.now()
                        };
                    } else {
                        const text = decodeBookText(buffer);
                        if (!text.trim() || /^\s*<(?:!doctype\s+html|html\b|head\b|body\b)/i.test(text)) {
                            throw new Error('没有取到可阅读的文本，请检查文件直链');
                        }
                        book = parseUploadedFile(bookTitle, text);
                        book.title = bookTitle;
                        book.addedAt = Date.now();
                    }
                    if (!await saveOnlineBook(book)) throw new Error('文件已下载，但未能保存到本机，请检查存储空间');
                    refreshBookshelf();
                    closeDrawer('drawer-online-search');
                    showToast(`《${bookTitle}》已保存到书架。`, 3500);
                } catch (err) {
                    if (download.signal.aborted) showToast(timedOut ? '下载超时，请检查网络后重试。' : '已取消下载。');
                    else showToast(`导入失败: ${err.message}`, 3500);
                } finally {
                    clearTimeout(deadline);
                    download.abort();
                    download = null;
                    if (customCancelBtn) customCancelBtn.hidden = true;
                    customFetchBtn.disabled = false;
                    customFetchBtn.textContent = '📥 抓取并导入书架';
                }
            });
        }
    }

    // ===== 9.7 书架搜索总装 =====
    function initShelfSearch() {
        initShelfControls();
        initOnlineBookSearch();
        import('./lib/reader-storage.mjs').then(({ initStoragePanel }) => {
            const countEntries = map => Object.values(map || {}).reduce((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);
            initStoragePanel({
                document, storage: navigator.storage,
                getStats: () => ({ books: Object.keys(state.books).length, highlights: countEntries(state.highlights), bookmarks: countEntries(state.bookmarks) }),
                exportBackup: exportBookshelfBackup,
                importBackup: importBookshelfBackup,
            });
        }).catch(() => {
            const button = document.getElementById('shelf-btn-storage-guard');
            if (button) button.addEventListener('click', () => showToast('存储面板加载失败，请刷新后重试；原书架备份入口仍可使用。'));
        });
    }

    // ===== 9.6 书架数据主权：备份导出与恢复 =====
    async function exportBookshelfBackup(legacy = null) {
        if (state.exportingBackup) {
            showToast('正在导出备份，请等待本次保存结束。');
            return;
        }
        state.exportingBackup = true;
        try { await writeBookshelfBackup(legacy); }
        finally { state.exportingBackup = false; }
    }

    async function writeBookshelfBackup(legacy) {
        showToast('⏳ 正在整理书架全量图书与进度备份…', 1500);
        if (!legacy) await customBooksReady;
        const {encodeBackupBook, planBackupFiles} = await loadReaderBackup();
        const bridge = window.LanmaoExport;
        const android = Boolean(bridge || window.LanmaoFiles || /LanmaoAndroidApp\//.test(window.navigator?.userAgent || ''));
        if (android && !bridge?.saveBlob) {
            showBackupReport('尚未保存备份', ['导出组件尚未就绪，请重新打开书架或更新应用后重试。原数据仍在本机。'], true);
            return;
        }
        const maxBytes = android ? bridge.maxBytes : Infinity;

        let customBooks = legacy ? legacy.books : [];
        const db = !legacy && typeof bookDb !== 'undefined' && bookDb;
        if (!legacy && !db && dbInstance) {
            customBooks = await new Promise((resolve, reject) => {
                const tx = dbInstance.transaction('custom_books', 'readonly');
                const req = tx.objectStore('custom_books').getAll();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => reject(req.error || new Error('书架读取失败'));
                tx.onabort = () => reject(tx.error || new Error('书架读取中止'));
            });
        }
        if (!readerSessionActive) throw Error('Reader session ended');
        const storage = legacy ? window.localStorage : readerStorage;
        const readerRecovery = [];
        // 原始字符串损坏时单独保留。无法访问存储时让导出失败，不用空数据冒充成功。
        function readForExport(key, type, fallback, parse = JSON.parse) {
            const raw = storage.getItem(key);
            if (raw === null) return fallback;
            try {
                const result = parse(raw);
                if (type === 'customBooks' ? !Array.isArray(result) : !isBackupRecord(result)) throw Error();
                return result;
            } catch {
                readerRecovery.push({type, raw});
                return fallback;
            }
        }
        const mirrorBooks = readForExport(STORAGE_KEY_CUSTOM_BOOKS, 'customBooks', []);

        // 同一次备份可能要从多个位置收集书籍。缺正文的占位或 PDF 镜像不能覆盖完整文件。
        const booksById = new Map();
        const openBooks = legacy ? [] : Object.values(state.books);
        const hasFullBody = book => Boolean(
            book?.format === 'pdf'
                ? book.pdfData?.byteLength
                : (Array.isArray(book?.chapters) && book.chapters.length && book.chapters.every(ch =>
                    !ch?._lazy && (Array.isArray(ch?.content) || typeof ch?.content === 'string')))
        );
        for (const book of [...mirrorBooks, ...openBooks, ...customBooks]) {
            if (!book?.id || Object.hasOwn(BUILTIN_BOOKS, book.id)) continue;
            const existing = booksById.get(book.id);
            if (existing && hasFullBody(existing) && !hasFullBody(book)) continue;
            booksById.set(book.id, book);
        }
        const entries = [];
        let missingPdfCount = 0;
        function encode(book) {
            if (!hasFullBody(book)) {
                if (book.format === 'pdf') { missingPdfCount++; return; }
                throw new Error('书架包含未完整读取的章节，请重试。');
            }
            entries.push({id: book.id, title: book.title, body: encodeBackupBook(book, maxBytes)});
        }
        if (db) {
            const books = db.booksForExport ? db.booksForExport() : await db.exportAllBooks();
            for await (const book of books) {
                if (!readerSessionActive) throw Error('Reader session ended');
                if (!book?.id || Object.hasOwn(BUILTIN_BOOKS, book.id)) continue;
                booksById.delete(book.id);
                encode(book);
            }
        }
        for (const book of booksById.values()) encode(book);

        const bookProgress = readForExport(STORAGE_KEY_BOOK_PROGRESS, 'bookProgress', {});
        const settings = readForExport(STORAGE_KEY_SETTINGS, 'settings', legacy ? {} : state.settings);
        let lastProgress = readForExport(STORAGE_KEY_PROGRESS, 'lastProgress', null);
        if (!legacy) {
            const latest = readerRecords.resolveProgress(bookProgress, lastProgress, pendingProgress);
            for (const [id, position] of Object.entries(latest.byBook)) bookProgress[id] = position;
            lastProgress = latest.last;
        }
        const readMarks = (key, type, highlights) => readForExport(key, type, {},
            raw => readerRecords.parseAnnotations(raw, highlights, () => readerRecovery.push({type, raw})));
        const bookmarks = readMarks(STORAGE_KEY_BOOKMARKS, 'bookmarks', false);
        const highlights = readMarks(STORAGE_KEY_HIGHLIGHTS, 'highlights', true);

        if (legacy && !booksById.size && !readerRecovery.length && !lastProgress &&
            ![bookProgress, bookmarks, highlights, settings].some(record => Object.keys(record || {}).length)) {
            showToast('此浏览器没有可导出的旧书架数据。');
            return;
        }

        const payload = {
            app: 'lanmao-reader-backup',
            version: 2,
            exportedAt: new Date().toISOString(),
            bookProgress: bookProgress,
            bookmarks,
            highlights,
            lastProgress: lastProgress,
            settings: settings
        };

        if (readerRecovery.length) payload.readerRecovery = readerRecovery;
        if (!legacy) {
            const {exportLearning} = await loadLearningBackup();
            if (!readerSessionActive) throw Error('Reader session ended');
            const rows = exportLearning(window.localStorage,readerUserId);
            payload.learning = rows.filter(row => !Object.hasOwn(row, 'raw'));
            const recovery = rows.filter(row => Object.hasOwn(row, 'raw'));
            if (recovery.length) payload.learningRecovery = recovery;
            if (typeof loadBookSoundscape === 'function') {
                const {readBookSoundMap} = await loadBookSoundscape();
                if (!readerSessionActive) throw Error('Reader session ended');
                const bookSounds = readBookSoundMap(window.localStorage, readerUserId);
                if (Object.keys(bookSounds).length) {
                    payload.bookSounds = bookSounds;
                }
            }
        }
        if (!readerSessionActive) throw Error('Reader session ended');
        const {files, omitted} = planBackupFiles(payload, entries, maxBytes);
        if (!files.length) {
            showBackupReport('备份超出单个文件上限', ['仅学习记录就超过了 64 MiB，未写入文件。请保留本机数据。'], true);
            return;
        }
        const partial = omitted.length > 0;
        const warnings = [];
        if (partial) warnings.push(`以下 ${omitted.length} 本书单独导出也超过 64 MiB，备份不含其正文，请另存原文件。\n` +
            omitted.map(book => '《' + book.title + '》').join('、'));
        if (partial || files.length > 1) {
            const size = (files.reduce((sum, file) => sum + file.size, 0) / 1048576).toFixed(1);
            const plan = files.length > 1
                ? `本次备份约 ${size} MiB，将分成 ${files.length} 卷。请逐卷选择保存位置。第 1 卷含全部学习记录，恢复时请逐卷导入。`
                : `其余书籍和学习记录约 ${size} MiB。`;
            if (!window.confirm([...warnings, plan, '继续保存吗？'].join('\n'))) {
                showToast('已取消导出，未写入文件。');
                return;
            }
        }
        if (legacy) {
            const owner = storage.getItem(LEGACY_OWNER_KEY);
            if (owner && owner !== readerUserId) throw Error('Legacy backup unavailable');
            storage.setItem(LEGACY_OWNER_KEY, readerUserId);
        }
        const dateStr = new Date().toISOString().slice(0, 10);
        const name = `lanmao-${legacy ? 'legacy-' : ''}bookshelf-backup-${dateStr}${partial ? '-partial' : ''}`;
        if (android) {
            for (const [i, file] of files.entries()) {
                if (!readerSessionActive) return;
                const part = files.length > 1 ? `-part-${i+1}-of-${files.length}` : '';
                showToast(`正在保存备份（${i+1}/${files.length}），请在系统中选择保存位置。`, 6000);
                const result = await bridge.saveBlob(file, name + part + '.json');
                if (!readerSessionActive) return;
                if (result !== 'done') {
                    const reason = {cancel:'已取消保存', busy:'另一个文件正在保存', timeout:'保存响应超时', 'too-large':'文件超过 64 MiB'}[result] || '保存失败';
                    const saved = i ? `已保存前 ${i} 卷，共 ${files.length} 卷。备份尚不完整，请重新导出。` :
                        result === 'cancel' ? '未写入备份。' : '未确认文件保存完成，请检查保存位置并重试。';
                    showBackupReport('备份未完成', [reason + '。' + saved], i > 0 || result !== 'cancel');
                    return;
                }
            }
        } else {
            const url = URL.createObjectURL(files[0]);
            const a = document.createElement('a');
            a.href = url;
            a.download = name + '.json';
            document.body.appendChild(a);
            try { a.click(); }
            finally {
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 30000);
            }
        }
        const count = entries.length - omitted.length;
        const summary = (legacy ? '旧书架' : '书架') + (partial || missingPdfCount ? '部分' : '') + (android ? '备份已保存' : '备份已发起下载') +
            `（${count} 本自定义书籍）。` + (android ? '' : '请在浏览器下载列表中确认保存完成。') +
            (legacy ? '保存后用「恢复书架备份」导入当前账号。' : '');
        if (files.length > 1) warnings.push(`共 ${files.length} 卷，恢复时请逐卷导入。学习记录在第 1 卷。`);
        if (missingPdfCount) warnings.push(`另有 ${missingPdfCount} 本 PDF 缺少正文，请保留或重新导入原文件。`);
        if (payload.learningRecovery?.length) warnings.push(`${payload.learningRecovery.length} 项异常学习记录已按原文单独保留，不会自动恢复。`);
        if (readerRecovery.length) warnings.push(readerRecovery.length + ' 项异常书架记录已单独保留，不会自动恢复。');
        showBackupReport('请核对导出的备份', [summary, ...warnings], warnings.length > 0);
    }

    function readLegacyBooks() {
        if (!window.indexedDB) return Promise.resolve([]);
        return new Promise((resolve, reject) => {
            const request = window.indexedDB.open(LEGACY_DB_NAME);
            let missing = false;
            request.onupgradeneeded = () => {
                missing = true;
                request.transaction.abort();
            };
            request.onerror = () => missing ? resolve([]) : reject(request.error);
            request.onblocked = () => reject(Error('Legacy book database blocked'));
            request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains('custom_books')) {
                    db.close();
                    resolve([]);
                    return;
                }
                try {
                    const tx = db.transaction('custom_books', 'readonly');
                    const books = tx.objectStore('custom_books').getAll();
                    tx.oncomplete = () => { db.close(); resolve(books.result || []); };
                    tx.onabort = () => { db.close(); reject(tx.error); };
                } catch (error) {
                    db.close();
                    reject(error);
                }
            };
        });
    }

    async function initLegacyBackup() {
        const panel = document.getElementById('reader-legacy-backup');
        const button = document.getElementById('reader-legacy-download');
        if (!panel || !button) return;
        try {
            const storage = window.localStorage;
            const owner = storage.getItem(LEGACY_OWNER_KEY);
            if (owner && owner !== readerUserId) return;
            const legacyKeys = [STORAGE_KEY_CUSTOM_BOOKS, STORAGE_KEY_BOOK_PROGRESS, STORAGE_KEY_PROGRESS,
                STORAGE_KEY_BOOKMARKS, STORAGE_KEY_HIGHLIGHTS, STORAGE_KEY_SETTINGS];
            if (!owner && !legacyKeys.some(key => storage.getItem(key) !== null) &&
                typeof window.indexedDB?.databases === 'function') {
                const databases = await window.indexedDB.databases();
                if (!databases.some(db => db.name === LEGACY_DB_NAME)) return;
            }
        } catch (_) {
            // Keep the manual recovery entry available when the browser cannot list storage.
        }
        if (!readerSessionActive) return;
        button.addEventListener('click', async () => {
            if (button.disabled) return;
            try {
                const owner = window.localStorage.getItem(LEGACY_OWNER_KEY);
                if (owner && owner !== readerUserId) {
                    panel.hidden = true;
                    return;
                }
                if (!window.confirm('请确认这台设备上的旧书架属于你。继续后，只有当前账号可以在这里重试下载旧备份。')) return;
                button.disabled = true;
                const run = async () => {
                    const latestOwner = window.localStorage.getItem(LEGACY_OWNER_KEY);
                    if (!readerSessionActive || (latestOwner && latestOwner !== readerUserId)) throw Error('Legacy backup unavailable');
                    await exportBookshelfBackup({books: await readLegacyBooks()});
                };
                if (navigator.locks) await navigator.locks.request(LEGACY_OWNER_KEY, run);
                else await run();
            } catch (_) {
                showToast('未能导出旧书架，请检查本机存储后重试。');
            } finally {
                button.disabled = false;
            }
        });
        panel.hidden = false;
    }

    function showPdfImportResult(title, saved) {
        showToast(saved
            ? `📖 已将 PDF《${title}》保存到本机书架。`
            : `⚠️ PDF《${title}》暂时可以阅读，但未能保存到本机。请保留原文件。`, saved ? 3200 : 4500);
    }

    // 部分恢复的结果保留在书架，直至用户关闭或完成下一次备份操作。
    function showBackupReport(title, messages, attention) {
        const panel = typeof document !== 'undefined' && document.getElementById?.('shelf-backup-report');
        if (panel) panel.hidden = !attention;
        if (!panel || !attention) {
            showToast(messages.join(' '), attention ? 12000 : 4800);
            return;
        }
        const toast = document.getElementById('reader-toast');
        if (toast) toast.hidden = true;
        panel.querySelector('h2').textContent = title;
        panel.querySelector('ul').replaceChildren(...messages.map(text => {
            const row = document.createElement('li');
            row.textContent = text;
            return row;
        }));
        const entry = document.getElementById('shelf-btn-storage-guard');
        panel.querySelector('button').onclick = () => {
            panel.hidden = true;
            entry?.focus();
        };
        if (state.activeView === 'bookshelf') {
            panel.focus({preventScroll:true});
            panel.scrollIntoView({block:'nearest'});
        }
    }

    const isBackupRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const hasPdfContent = book => Boolean(book.pdfData?.byteLength || book.pdfUrl || book._lazyPdf);
    // Only comparable timestamps can replace an existing position. Older backups
    // without timestamps can still fill in a position on a new device.
    function prefersBackupProgress(local, incoming) {
        return isBackupRecord(incoming) && (!isBackupRecord(local) ||
            (Number.isFinite(incoming.timestamp) && Number.isFinite(local.timestamp) && incoming.timestamp > local.timestamp));
    }

    function mergeBackupProgress(data) {
        const positions = readerRecords.readMap(readerStorage, STORAGE_KEY_BOOK_PROGRESS);
        const merged = Object.assign(Object.create(null), positions);
        const recent = readerRecords.readMap(readerStorage, STORAGE_KEY_PROGRESS);
        const local = readerRecords.resolveProgress(positions, recent, pendingProgress);
        Object.assign(merged, local.byBook);
        const last = local.last;
        let invalid = 0;
        const incoming = isBackupRecord(data.bookProgress) ? data.bookProgress : {};
        if (data.bookProgress != null && !isBackupRecord(data.bookProgress)) invalid++;
        for (const [id, position] of Object.entries(incoming)) {
            if (!id || Object.hasOwn(Object.prototype, id) || !readerRecords.validPosition(position) ||
                (position.bookId != null && position.bookId !== id)) {
                invalid++;
                continue;
            }
            if (prefersBackupProgress(merged[id], position)) merged[id] = position;
        }
        const backupRecent = data.lastProgress;
        const backupRecentValid = typeof backupRecent?.bookId === 'string' && backupRecent.bookId &&
            !Object.hasOwn(Object.prototype, backupRecent.bookId) && readerRecords.validPosition(backupRecent);
        if (backupRecent != null && !backupRecentValid) invalid++;
        if (backupRecentValid) {
            const id = backupRecent.bookId;
            if (prefersBackupProgress(merged[id], backupRecent)) merged[id] = backupRecent;
        }
        readerStorage.setItem(STORAGE_KEY_BOOK_PROGRESS, JSON.stringify(merged));
        pendingProgress.clear();
        const selected = backupRecentValid && prefersBackupProgress(last, backupRecent) ? backupRecent : last;
        const latest = readerRecords.resolveProgress(merged, selected).last;
        if (latest) readerStorage.setItem(STORAGE_KEY_PROGRESS, JSON.stringify(latest));
        return invalid;
    }

    function mergeBackupBookmarks(incoming) {
        const previous = state.bookmarks;
        const map = Object.fromEntries(Object.entries(previous).map(([id, rows]) => [id, rows.slice()]));
        const stats = readerRecords.appendAnnotations(map, incoming);
        if (stats.added) {
            state.bookmarks = map;
            if (!saveBookmarks()) {
                state.bookmarks = previous;
                updateBookmarkCountBadge();
                updateBookmarkButtonState();
                return null;
            }
        }
        return stats;
    }

    let finishCustomBooksLoad;
    const customBooksReady = new Promise(resolve => { finishCustomBooksLoad = resolve; });
    let restoringBackup = false;
    function importBookshelfBackup(file) {
        if (!file || restoringBackup) return;
        restoringBackup = true;
        const reader = new FileReader();
        const readFailed = () => {
            restoringBackup = false;
            showToast('无法读取备份文件，请重新选择。');
        };
        reader.onerror = readFailed;
        reader.onabort = readFailed;
        reader.onload = async (e) => {
            try {
                const data = JSON.parse(e.target.result);
                if (!data || data.app !== 'lanmao-reader-backup' || !Array.isArray(data.customBooks)) {
                    showToast('⚠️ 非法备份文件格式，请选择有效的蓝昴书架备份');
                    return;
                }

                if (data.version != null && ![1, 2].includes(data.version)) {
                    showToast('当前阅读器无法识别这个备份版本，未写入任何内容。请保留原文件。', 6500);
                    return;
                }
                await customBooksReady;
                if (!readerSessionActive) return;
                const learning = data.learning ?? [];
                if (!Array.isArray(learning)) throw Error('Invalid learning backup');
                const count = map => Object.values(map || {}).reduce((n,v)=>n+(Array.isArray(v)?v.length:0),0);
                const cards = learning.filter(row=>row?.type==='card').length;
                const recoveryCount = Array.isArray(data.learningRecovery) ? data.learningRecovery.length : 0;
                const readerRecoveryCount = Array.isArray(data.readerRecovery) ? data.readerRecovery.length : 0;
                const recoveryNote = [
                    recoveryCount ? `${recoveryCount} 项异常学习记录` : '',
                    readerRecoveryCount ? `${readerRecoveryCount} 项异常书架记录` : '',
                ].filter(Boolean).join('和') + (recoveryCount || readerRecoveryCount ? '仅保留在备份文件中，请保留原文件。' : '');
                const {index, count: parts} = data.part || {};
                const partNote = Number.isSafeInteger(index) && Number.isSafeInteger(parts) && parts > 1 && index > 0 && index <= parts
                    ? `这是第 ${index}/${parts} 卷。学习记录在第 1 卷，请逐卷导入。` : '';
                const omittedNote = Array.isArray(data.omittedBooks) && data.omittedBooks.length
                    ? `有 ${data.omittedBooks.length} 本书超出导出上限，备份不含其正文。请保留原文件。` : '';
                const preview = partNote + omittedNote + '备份内有 '+data.customBooks.length+' 本自定义书、'+count(data.highlights)+' 条划线、'+count(data.bookmarks)+' 个书签、'+cards+' 张复习卡及 '+(learning.length-cards)+' 项学习记录。'+recoveryNote+'重复卡片和同日复盘保留本机版本。阅读进度取较新记录，导入有效排版，翻页音和音量键沿用本机设置。恢复到当前账号？';
                if (!window.confirm(preview)) return;
                const backupModule = learning.length ? await loadLearningBackup() : null;
                if (!readerSessionActive) return;
                let restoredCount = 0;
                let failedCount = 0;
                let existingCount = 0;
                for (const book of data.customBooks) {
                    if (!book || typeof book.id !== 'string' || !book.id.trim() || typeof book.title !== 'string' || !book.title.trim() ||
                        Object.hasOwn(Object.prototype, book.id) || (book.format !== 'pdf' && !readerRecords.hasTextChapters(book.chapters))) {
                        failedCount++;
                        continue;
                    }
                    const existing = state.books[book.id];
                    const fillsPdf = existing?.format === 'pdf' && !hasPdfContent(existing) && book.format === 'pdf';
                    const fillsGutenberg = isGutenbergArchive(existing) && book.format !== 'pdf' &&
                        !isGutenbergArchive(book) && book.chapters.some(chapter => Array.isArray(chapter?.content) &&
                            chapter.content.some(line => typeof line === 'string' && line.trim()));
                    if (existing && !fillsPdf && !fillsGutenberg) { existingCount++; continue; }

                    if (book.format === 'pdf') {
                        try {
                            if (typeof book.pdfDataBase64 !== 'string') throw new Error('Missing PDF');
                            const binary = atob(book.pdfDataBase64);
                            if (!binary.startsWith('%PDF-')) throw new Error('Invalid PDF header');
                            const bytes = new Uint8Array(binary.length);
                            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                            book.pdfData = bytes.buffer;
                            delete book.pdfDataBase64;
                            delete book._blobUrl;
                            delete book._lazyPdf;
                            delete book.pdfUrl;
                        } catch (_) {
                            failedCount++;
                            continue;
                        }
                        if (!Array.isArray(book.chapters) || !book.chapters.length ||
                            book.chapters.some(ch => !isBackupRecord(ch) || !Number.isSafeInteger(ch.page) || ch.page <= 0)) {
                            book.chapters = [{ title: book.title, page: 1 }];
                        }
                    }
                    if (!readerSessionActive) return;
                    const saved = await saveOnlineBook(labelShelfEdition(book));
                    if (saved) restoredCount++;
                    else failedCount++;
                }

                if (!readerSessionActive) return;
                const unsaved = [];
                const warnings = [];
                const learningResult = backupModule?.restoreLearning(window.localStorage,readerUserId,learning);
                if(learningResult?.failed)unsaved.push(learningResult.failed+' 项学习资料');
                if (data.bookProgress != null || data.lastProgress != null) {
                    try {
                        const invalid = mergeBackupProgress(data);
                        if (invalid) warnings.push(invalid + ' 项阅读进度格式异常，已跳过。');
                    } catch { unsaved.push('阅读进度'); }
                }

                if (data.settings != null) {
                    const {layout, invalid} = readerRecords.readerLayout(data.settings);
                    if (invalid.length) warnings.push(invalid.length + ' 项排版设置无效，已跳过。');
                    if (Object.keys(layout).length) {
                        const before = state.settings;
                        try {
                            readerRecords.readMap(readerStorage, STORAGE_KEY_SETTINGS);
                            state.settings = {...before, ...layout};
                            if (!saveSettings()) throw new Error('Settings not saved');
                            applySettings();
                        } catch {
                            state.settings = before;
                            unsaved.push('排版设置');
                        }
                    }
                }

                if (data.bookmarks != null) {
                    const stats = mergeBackupBookmarks(data.bookmarks);
                    if (!stats) unsaved.push('书签');
                    else if (stats.invalid) warnings.push(stats.invalid + ' 条书签格式异常，已跳过。');
                    renderBookmarksList();
                }

                if (data.highlights != null) {
                    const saved = await saveHighlights({kind:'restore', records:data.highlights});
                    if (!readerSessionActive) return;
                    if (!saved) unsaved.push('划线');
                    else {
                        const {invalid, excess} = saved.stats;
                        if (invalid) warnings.push(invalid + ' 条划线格式异常，已跳过。');
                        if (excess) warnings.push('每本书最多 ' + readerRecords.HIGHLIGHT_LIMIT + ' 条划线，另有 ' + excess + ' 条未导入。');
                        renderHighlightsList();
                        applyChapterHighlights();
                        if (state.searchSession) applySearchHighlights();
                    }
                }

                if (isBackupRecord(data.bookSounds) && typeof loadBookSoundscape === 'function') {
                    const {readBookSoundMap, writeBookSoundMap, mergeBookSoundMaps} = await loadBookSoundscape();
                    if (!readerSessionActive) throw Error('Reader session ended');
                    const mergedBookSounds = mergeBookSoundMaps(
                        readBookSoundMap(window.localStorage, readerUserId),
                        data.bookSounds,
                    );
                    if (!writeBookSoundMap(window.localStorage, readerUserId, mergedBookSounds)) {
                        unsaved.push('书籍声景');
                    }
                }

                refreshBookshelf();
                const summary = [`已保存 ${restoredCount} 本书。`];
                if (partNote) summary.push(partNote);
                if (omittedNote) summary.push(omittedNote);
                if (existingCount) summary.push('保留本机已有的 ' + existingCount + ' 本书。');
                if (recoveryNote) summary.push(recoveryNote);
                if(learningResult)summary.push('学习资料新增 '+learningResult.added+' 项，保留本机 '+learningResult.kept+' 项。');
                if (failedCount) summary.push(`${failedCount} 本未能保存。`);
                if (unsaved.length) summary.push(`${unsaved.join('、')}未能写入本机。`);
                summary.push(...warnings);
                const partial = failedCount || unsaved.length || warnings.length;
                if (partial) summary.push('请保留原备份，检查文件和本机存储后重试。');
                else if (!recoveryNote && data.bookProgress != null) summary.push('阅读记录已合并。');
                showBackupReport(partial || recoveryNote ? '部分内容未恢复' : '请核对备份内容', summary, Boolean(partial || recoveryNote || omittedNote || partNote));
            } catch (err) {
                if (readerSessionActive) showBackupReport('未能完成恢复', ['请保留原备份，检查文件和本机存储后重试。'], true);
            } finally {
                restoringBackup = false;
            }
        };
        try { reader.readAsText(file); } catch (_) { readFailed(); }
    }

    function setImportingState(isImporting, message) {
        const shelfInput = document.getElementById('shelf-file-input');
        if (shelfInput) shelfInput.disabled = isImporting;
        const quickInput = document.getElementById('shelf-quick-file');
        if (quickInput) quickInput.disabled = isImporting;
        const drawerInput = document.getElementById('file-input');
        if (drawerInput) drawerInput.disabled = isImporting;
        const shelfDrop = document.getElementById('shelf-drop-zone');
        if (shelfDrop) {
            shelfDrop.classList.toggle('is-importing', isImporting);
        }
        const drawerDrop = document.getElementById('drop-zone');
        if (drawerDrop) {
            drawerDrop.classList.toggle('is-importing', isImporting);
        }
        const shelfOverlay = document.getElementById('shelf-import-overlay');
        if (shelfOverlay) {
            shelfOverlay.hidden = !isImporting;
            if (message) {
                const textEl = shelfOverlay.querySelector('.loading-text');
                if (textEl) textEl.textContent = message;
            }
        }
        const drawerOverlay = document.getElementById('drawer-import-overlay');
        if (drawerOverlay) {
            drawerOverlay.hidden = !isImporting;
            if (message) {
                const textEl = drawerOverlay.querySelector('.loading-text');
                if (textEl) textEl.textContent = message;
            }
        }
    }

    function resetFileInputs() {
        const shelfInput = document.getElementById('shelf-file-input');
        if (shelfInput) shelfInput.value = '';
        const quickInput = document.getElementById('shelf-quick-file');
        if (quickInput) quickInput.value = '';
        const drawerInput = document.getElementById('file-input');
        if (drawerInput) drawerInput.value = '';
    }

    function handleLocalFileInput(file) {
        if (!file) {
            resetFileInputs();
            return;
        }
        const cleanName = file.name ? file.name.replace(/\.[^/.]+$/, '').trim() : '本地书籍';
        setImportingState(true, `正在载入《${cleanName}》，请稍候…`);
        showToast(`正在载入《${cleanName}》，请稍候…`, 2500);

        const finishImport = () => {
            setImportingState(false);
            resetFileInputs();
        };

        const reader = new FileReader();
        reader.onload = function (e) {
            if (!readerSessionActive) { finishImport(); return; }
            const buffer = e.target.result;
            if (!buffer || buffer.byteLength === 0) {
                finishImport();
                showToast('文件内容为空，请重新选择');
                return;
            }

            // 0. PDF 格式检测与 3D 翻页入库
            const uint8 = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 5));
            const isPdfExt = file.name.toLowerCase().endsWith('.pdf');
            const isPdfType = file.type === 'application/pdf';
            const isPdfMagic = String.fromCharCode(...uint8) === '%PDF-';
            if ((isPdfExt || isPdfType) && !isPdfMagic) {
                finishImport();
                showToast('文件缺少有效的 PDF 文件头，请检查下载内容后重新选择。', 4200);
                return;
            }
            if (isPdfMagic) {
                const bookObj = {
                    id: 'custom_pdf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
                    title: cleanName || '本地 PDF 文档',
                    author: '本地导入 PDF',
                    coverEmoji: '📑',
                    format: 'pdf',
                    pdfData: buffer,
                    chapters: [{ title: cleanName || '本地 PDF 文档', page: 1 }],
                    totalPages: 1
                };
                saveCustomBook(bookObj, saved => showPdfImportResult(bookObj.title, saved));
                switchView('reader', bookObj.id, 0, 1);
                closeAllDrawers();
                finishImport();
                return;
            }

            // 1. 严格检查二进制头与文件类型（拒绝未解压的 EPUB / ZIP 二进制压缩包）
            const isZipMagic = uint8[0] === 0x50 && uint8[1] === 0x4B && uint8[2] === 0x03 && uint8[3] === 0x04;
            const isEpubExt = file.name.toLowerCase().endsWith('.epub');

            if (isZipMagic || isEpubExt) {
                finishImport();
                showToast('⚠️ 暂不支持 EPUB 压缩格式，请导入 TXT 或 Markdown (.md) 纯文本书籍', 4000);
                return;
            }

            const finalizeImportedBook = bookObj => {
                saveCustomBook(bookObj, (success) => {
                    if (success) {
                        showToast(`📖 已载入《${bookObj.title}》，已保存在本机书架！`, 3200);
                    } else {
                        showToast(`⚠️ 《${bookObj.title}》已载入临时阅读，但本机存储已满，刷新可能不会保留`, 4000);
                    }
                });
                switchView('reader', bookObj.id, 0, 1);
                closeAllDrawers();
                finishImport();
            };

            setImportingState(true, `正在后台解析《${cleanName}》章节…`);
            getReaderWorkerClient().then(worker => worker.parseBuffer(file.name, buffer)).then(parsed => {
                if (!readerSessionActive) { finishImport(); return; }
                if (parsed?.empty || !parsed?.book) {
                    finishImport();
                    showToast('文件解析为空，请重新选择');
                    return;
                }
                finalizeImportedBook(parsed.book);
            }, () => {
                if (!readerSessionActive) { finishImport(); return; }
                const text = decodeBookText(buffer);
                if (!text || !text.trim()) {
                    finishImport();
                    showToast('文件解析为空，请重新选择');
                    return;
                }
                finalizeImportedBook(parseUploadedFile(file.name, text));
            });
        };
        reader.onerror = reader.onabort = () => {
            finishImport();
            if (readerSessionActive) showToast('文件未能读完，请重新选择。');
        };
        try { reader.readAsArrayBuffer(file); }
        catch (_) { reader.onerror(); }
    }

    // 伴读声音由 reader-audio.js 与全站共用音源管理。

    // ===== 12. 全屏沉浸切换 =====
    function toggleFullscreen() {
        const doc = document;
        const docEl = document.documentElement;
        const isFull = doc.fullscreenElement || doc.webkitFullscreenElement || doc.mozFullScreenElement || doc.msFullscreenElement;

        if (!isFull) {
            const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen || docEl.mozRequestFullScreen || docEl.msRequestFullscreen;
            if (req) {
                try {
                    const res = req.call(docEl);
                    if (res && res.catch) {
                        res.catch(() => toggleVisualFullscreen());
                    }
                } catch (_) {
                    toggleVisualFullscreen();
                }
            } else {
                toggleVisualFullscreen();
            }
        } else {
            const exit = doc.exitFullscreen || doc.webkitExitFullscreen || doc.mozCancelFullScreen || doc.msExitFullscreen;
            if (exit) {
                try {
                    const res = exit.call(doc);
                    if (res && res.catch) res.catch(() => {});
                } catch (_) {}
            }
            if (document.body.classList.contains('reader-visual-fullscreen')) {
                toggleVisualFullscreen(false);
            }
        }
    }

    function toggleVisualFullscreen(force) {
        const isVisual = typeof force === 'boolean' ? !force : document.body.classList.contains('reader-visual-fullscreen');
        const active = !isVisual;
        document.body.classList.toggle('reader-visual-fullscreen', active);
        showToast(active ? '📱 已进入沉浸全屏模式' : '已退出沉浸全屏模式');
    }

    // ===== 12.5 一键切换上下长卷 / 左右翻页模式 (笔趣阁同款流畅连读) =====
    function toggleReadingMode() {
        if (state.isPdfMode) {
            showToast('📑 PDF 使用固定版面，支持手势翻页与双击放大', 2800);
            return;
        }
        const willBeScroll = state.settings.mode !== 'scroll';
        state.settings.mode = willBeScroll ? 'scroll' : 'flip';
        if (willBeScroll) {
            state.settings.animMode = 'scroll';
        } else {
            if (state.settings.animMode === 'scroll') {
                state.settings.animMode = 'slide';
            }
        }
        applySettings();
        saveSettings();
        if (state.activeView === 'reader') {
            renderChapter(state.currentChapterIndex, 1);
        }
        if (willBeScroll) {
            showToast('📜 已开启笔趣阁同款无限长卷（向下平滑连读）', 2800);
        } else {
            showToast('📖 已开启微信读书左右分页翻页', 2400);
        }
    }

    // ===== 12.5 原生 Web Speech 语音听书系统 (逐段高亮朗读/语速调节/自动跨章翻页) =====
    function isTTSSupported() {
        return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance !== 'undefined';
    }

    function getTTSParagraphs() {
        const list = [];
        let blocks = [];
        if (state.openPageFlipInstance) {
            blocks = Array.from(document.querySelectorAll('#openpageflip-stage .opf-page-inner h2, #openpageflip-stage .opf-page-inner p'));
        } else {
            blocks = Array.from(document.querySelectorAll('#reader-content h2, #reader-content p'));
        }

        blocks = blocks.filter(el => (el.textContent || '').trim().length > 0);

        if (blocks.length > 0) {
            return blocks.map(el => ({ el, text: el.textContent.trim() }));
        }

        // 兜底：从内存书籍数据结构解析纯文本段落
        const book = state.currentBook;
        if (book && book.chapters && book.chapters[state.currentChapterIndex]) {
            const chap = book.chapters[state.currentChapterIndex];
            if (chap.title) list.push({ el: null, text: chap.title.trim() });
            if (Array.isArray(chap.content)) {
                chap.content.forEach(p => {
                    const t = (p || '').trim();
                    if (t) list.push({ el: null, text: t });
                });
            } else if (typeof chap.content === 'string') {
                chap.content.split(/\r?\n+/).forEach(p => {
                    const t = (p || '').trim();
                    if (t) list.push({ el: null, text: t });
                });
            }
        }
        return list;
    }

    function findActiveParagraphIndex(paras) {
        if (!paras || paras.length === 0) return 0;
        const viewport = document.getElementById('reader-viewport');

        // 滚动模式：匹配视口上沿最靠近的段落
        if (state.settings.mode === 'scroll' && viewport) {
            const vpTop = viewport.scrollTop;
            for (let i = 0; i < paras.length; i++) {
                if (paras[i].el && paras[i].el.offsetTop >= vpTop - 40) {
                    return i;
                }
            }
            return 0;
        }

        // 左右分页模式：匹配当前页的段落
        if (!state.openPageFlipInstance && viewport) {
            const colWidth = viewport.clientWidth || 820;
            const colGap = window.innerWidth >= 900 ? 60 : 48;
            const step = colWidth + colGap;
            const pageOffset = (state.currentPage - 1) * step;
            for (let i = 0; i < paras.length; i++) {
                if (paras[i].el && paras[i].el.offsetLeft >= pageOffset - 20) {
                    return i;
                }
            }
            return 0;
        }

        // 3D 卷页模式：匹配当前卡片内的段落
        if (state.openPageFlipInstance) {
            const cards = Array.from(document.querySelectorAll('#openpageflip-stage .opf-page-card'));
            const currentCard = cards[state.currentPage - 1];
            if (currentCard) {
                for (let i = 0; i < paras.length; i++) {
                    if (paras[i].el && currentCard.contains(paras[i].el)) {
                        return i;
                    }
                }
            }
        }

        return 0;
    }

    function updateTTSBarUI() {
        const bar = document.getElementById('reader-tts-bar');
        const indicator = document.getElementById('tts-paragraph-indicator');
        const icon = document.getElementById('tts-btn-icon');
        const speedBtn = document.getElementById('tts-btn-speed');

        if (!bar) return;

        if (state.tts.active) {
            bar.classList.remove('hidden');
            if (state.tts.paused) {
                bar.classList.add('paused');
                if (icon) icon.textContent = '▶';
            } else {
                bar.classList.remove('paused');
                if (icon) icon.textContent = '⏸';
            }

            const total = state.tts.paragraphs.length;
            const current = Math.min(total, state.tts.currentParaIndex + 1);
            if (indicator) {
                indicator.textContent = total > 0 ? `第 ${current} / ${total} 段` : '准备朗读中...';
            }
        } else {
            bar.classList.add('hidden');
            bar.classList.remove('paused');
            if (icon) icon.textContent = '▶';
            if (indicator) {
                indicator.textContent = '朗读准备就绪';
            }
        }

        if (speedBtn) {
            speedBtn.textContent = `${state.tts.rate.toFixed(1)}x`;
            speedBtn.title = `调节语速 (当前: ${state.tts.rate.toFixed(1)}x)`;
        }

        updateTTSTimerUI();
    }

    function scrollOrTurnToParagraph(el) {
        if (!el) return;

        // 滚动模式
        if (state.settings.mode === 'scroll') {
            try {
                el.scrollIntoView({ behavior: readerScrollBehavior(), block: 'center' });
            } catch (_) {
                el.scrollIntoView();
            }
            return;
        }

        // 左右栏分页模式
        const viewport = document.getElementById('reader-viewport');
        if (!state.openPageFlipInstance && viewport) {
            const colWidth = viewport.clientWidth || 820;
            const colGap = window.innerWidth >= 900 ? 60 : 48;
            const step = colWidth + colGap;
            const targetPage = Math.max(1, Math.min(state.totalPages, Math.floor((el.offsetLeft + 8) / step) + 1));
            if (state.currentPage !== targetPage) {
                goToPage(targetPage);
            }
            return;
        }

        // 3D 卷页模式
        if (state.openPageFlipInstance) {
            const card = el.closest('.opf-page-card');
            if (card) {
                const allCards = Array.from(document.querySelectorAll('#openpageflip-stage .opf-page-card'));
                const cardIdx = allCards.indexOf(card);
                if (cardIdx >= 0 && cardIdx !== state.currentPage - 1) {
                    state.openPageFlipInstance.turnTo(cardIdx);
                }
            }
        }
    }

    function speakCurrentParagraph() {
        if (!state.tts.active || !isTTSSupported()) return;

        const requestId = state.tts.requestId = (state.tts.requestId || 0) + 1;
        state.tts.utterance = null;
        // 清空所有旧的段落高亮
        document.querySelectorAll('.tts-active-para').forEach(el => el.classList.remove('tts-active-para'));

        // 结束所有在播语音
        try {
            window.speechSynthesis.cancel();
        } catch (_) {}

        const paras = state.tts.paragraphs;
        if (!paras || paras.length === 0) {
            stopTTS();
            return;
        }

        // 如果超出本章段落范围，触发自动翻入下一章
        if (state.tts.currentParaIndex >= paras.length) {
            if (state.tts.sleepTimer && state.tts.sleepTimer.mode === 'chapter') {
                showToast('⏱️ 本章已朗读完毕，定时休眠已自动停止听书', 3500);
                stopTTS();
                return;
            }
            if (state.currentBook && state.currentChapterIndex < state.currentBook.chapters.length - 1) {
                const indicator = document.getElementById('tts-paragraph-indicator');
                if (indicator) indicator.textContent = '📖 本章已读完，正在翻入下一章...';
                goToChapter(state.currentChapterIndex + 1, 1);
                setTimeout(() => {
                    if (state.tts.active && state.tts.requestId === requestId) {
                        state.tts.paragraphs = getTTSParagraphs();
                        state.tts.currentParaIndex = 0;
                        speakCurrentParagraph();
                    }
                }, 500);
            } else {
                showToast('🎉 全书已朗读完毕！', 3000);
                stopTTS();
            }
            return;
        }

        const item = paras[state.tts.currentParaIndex];
        if (!item || !item.text) {
            state.tts.currentParaIndex++;
            speakCurrentParagraph();
            return;
        }

        // 段落聚焦与视口对齐
        if (item.el) {
            item.el.classList.add('tts-active-para');
            scrollOrTurnToParagraph(item.el);
        }

        updateTTSBarUI();

        try {
            const utterance = new window.SpeechSynthesisUtterance(item.text);
            utterance.rate = state.tts.rate || 1.0;
            utterance.lang = 'zh-CN';
            state.tts.utterance = utterance;

            utterance.onend = () => {
                if (!state.tts.active || state.tts.paused || state.tts.utterance !== utterance || state.tts.requestId !== requestId) return;
                state.tts.utterance = null;
                state.tts.currentParaIndex++;
                speakCurrentParagraph();
            };

            utterance.onerror = (e) => {
                if (state.tts.utterance !== utterance || state.tts.requestId !== requestId) return;
                state.tts.utterance = null;
                if (e && (e.error === 'canceled' || e.error === 'interrupted')) return;
                if (state.tts.active && !state.tts.paused) {
                    state.tts.currentParaIndex++;
                    speakCurrentParagraph();
                }
            };

            window.speechSynthesis.speak(utterance);
        } catch (err) {
            console.warn('SpeechSynthesis error:', err);
            showToast('语音朗读遇到错误，请重试');
            stopTTS();
        }
    }

    function startTTS(fromIndex) {
        if (state.isPdfMode || (state.currentBook && state.currentBook.format === 'pdf')) {
            showToast('📑 PDF 画册版式暂不支持逐段文本提取，请使用 TXT/Markdown 小说听书', 3000);
            return;
        }

        if (!isTTSSupported()) {
            showToast('⚠️ 当前浏览器不支持语音合成 (Web Speech API)，建议使用 Chrome/Edge/Safari 体验', 3500);
            return;
        }

        state.tts.active = true;
        state.tts.paused = false;
        state.tts.paragraphs = getTTSParagraphs();

        if (state.tts.paragraphs.length === 0) {
            showToast('当前章节无朗读正文内容', 2500);
            stopTTS();
            return;
        }

        const targetIdx = typeof fromIndex === 'number' ? fromIndex : findActiveParagraphIndex(state.tts.paragraphs);
        state.tts.currentParaIndex = Math.max(0, Math.min(state.tts.paragraphs.length - 1, targetIdx));
        updateTTSBarUI();
        speakCurrentParagraph();
        showToast('🎙️ 听书已开启，点击浮条可暂停/切段/调速', 2200);
    }

    function toggleTTS() {
        if (!state.tts.active) {
            startTTS();
            return;
        }

        if (state.tts.paused) {
            state.tts.paused = false;
            updateTTSBarUI();
            speakCurrentParagraph();
        } else {
            state.tts.paused = true;
            try {
                if (isTTSSupported()) window.speechSynthesis.cancel();
            } catch (_) {}
            updateTTSBarUI();
        }
    }

    function ttsNext() {
        if (!state.tts.active) {
            startTTS();
            return;
        }
        state.tts.paused = false;
        state.tts.currentParaIndex++;
        speakCurrentParagraph();
    }

    function ttsPrev() {
        if (!state.tts.active) {
            startTTS();
            return;
        }
        state.tts.paused = false;
        state.tts.currentParaIndex = Math.max(0, state.tts.currentParaIndex - 1);
        speakCurrentParagraph();
    }

    function cycleTTSSpeed() {
        const speeds = [0.8, 1.0, 1.2, 1.5, 2.0];
        const curIdx = speeds.indexOf(state.tts.rate);
        const nextIdx = (curIdx + 1) % speeds.length;
        state.tts.rate = speeds[nextIdx >= 0 ? nextIdx : 1];
        updateTTSBarUI();
        showToast(`🔊 朗读语速已调至 ${state.tts.rate.toFixed(1)}x`, 1500);

        if (state.tts.active && !state.tts.paused) {
            speakCurrentParagraph();
        }
    }

    function formatTimerSeconds(sec) {
        const m = Math.floor(sec / 60);
        const s = sec % 60;
        return `${m}:${String(s).padStart(2, '0')}`;
    }

    function updateTTSTimerUI() {
        const timerBtn = document.getElementById('tts-btn-timer');
        const timerText = document.getElementById('tts-timer-text');
        if (!timerBtn || !timerText) return;

        const timer = state.tts.sleepTimer;
        if (!timer || !timer.mode) {
            timerBtn.classList.remove('active');
            timerText.hidden = true;
            timerText.textContent = '';
            timerBtn.title = '听书定时休眠 (当前: 关闭)';
            return;
        }

        timerBtn.classList.add('active');
        timerText.hidden = false;

        if (timer.mode === 'chapter') {
            timerText.textContent = '本章';
            timerBtn.title = '听书定时休眠 (当前: 读完本章停止)';
        } else {
            const display = timer.remainingSeconds > 60 ? `${Math.ceil(timer.remainingSeconds / 60)}m` : `${timer.remainingSeconds}s`;
            timerText.textContent = display;
            timerBtn.title = `听书定时休眠 (剩余: ${formatTimerSeconds(timer.remainingSeconds)})`;
        }
    }

    function startSleepTimerInterval() {
        if (!state.tts.sleepTimer) return;
        if (state.tts.sleepTimer.intervalId) {
            clearInterval(state.tts.sleepTimer.intervalId);
            state.tts.sleepTimer.intervalId = null;
        }

        if (typeof state.tts.sleepTimer.mode === 'number') {
            state.tts.sleepTimer.intervalId = setInterval(() => {
                if (!state.tts.active || state.tts.paused) return;
                state.tts.sleepTimer.remainingSeconds--;
                updateTTSTimerUI();
                if (state.tts.sleepTimer.remainingSeconds <= 0) {
                    clearInterval(state.tts.sleepTimer.intervalId);
                    state.tts.sleepTimer.intervalId = null;
                    showToast('⏱️ 定时休眠已到，听书已自动平滑停止。祝你好梦！', 3500);
                    stopTTS();
                }
            }, 1000);
        }
    }

    function clearSleepTimer() {
        if (state.tts && state.tts.sleepTimer) {
            if (state.tts.sleepTimer.intervalId) {
                clearInterval(state.tts.sleepTimer.intervalId);
                state.tts.sleepTimer.intervalId = null;
            }
            state.tts.sleepTimer.mode = null;
            state.tts.sleepTimer.remainingSeconds = 0;
            updateTTSTimerUI();
        }
    }

    function cycleTTSSleepTimer() {
        if (!state.tts.sleepTimer) {
            state.tts.sleepTimer = { mode: null, remainingSeconds: 0, intervalId: null };
        }

        // 循环档位：关闭 -> 15分钟 -> 30分钟 -> 45分钟 -> 读完本章后停止 -> 关闭
        const modes = [null, 15, 30, 45, 'chapter'];
        const curIdx = modes.indexOf(state.tts.sleepTimer.mode);
        const nextMode = modes[(curIdx + 1) % modes.length];

        if (state.tts.sleepTimer.intervalId) {
            clearInterval(state.tts.sleepTimer.intervalId);
            state.tts.sleepTimer.intervalId = null;
        }

        state.tts.sleepTimer.mode = nextMode;

        if (nextMode === null) {
            state.tts.sleepTimer.remainingSeconds = 0;
            showToast('⏱️ 定时停止已关闭');
        } else if (nextMode === 'chapter') {
            state.tts.sleepTimer.remainingSeconds = 0;
            showToast('⏱️ 听书将在当前章节读完后自动停止');
        } else {
            state.tts.sleepTimer.remainingSeconds = nextMode * 60;
            startSleepTimerInterval();
            showToast(`⏱️ 听书将在 ${nextMode} 分钟后自动停止`);
        }

        updateTTSTimerUI();
    }

    function stopTTS() {
        state.tts.requestId = (state.tts.requestId || 0) + 1;
        state.tts.active = false;
        state.tts.paused = false;
        state.tts.utterance = null;
        clearSleepTimer();
        try {
            if (isTTSSupported()) window.speechSynthesis.cancel();
        } catch (_) {}
        document.querySelectorAll('.tts-active-para').forEach(el => el.classList.remove('tts-active-para'));
        updateTTSBarUI();
    }

    function initTTSControls() {
        const topBtn = document.getElementById('reader-btn-tts');
        if (topBtn) {
            topBtn.addEventListener('click', () => {
                if (state.tts.active) {
                    toggleTTS();
                } else {
                    startTTS();
                }
            });
        }

        const toggleBtn = document.getElementById('tts-btn-toggle');
        if (toggleBtn) toggleBtn.addEventListener('click', toggleTTS);

        const prevBtn = document.getElementById('tts-btn-prev');
        if (prevBtn) prevBtn.addEventListener('click', ttsPrev);

        const nextBtn = document.getElementById('tts-btn-next');
        if (nextBtn) nextBtn.addEventListener('click', ttsNext);

        const speedBtn = document.getElementById('tts-btn-speed');
        if (speedBtn) speedBtn.addEventListener('click', cycleTTSSpeed);

        const timerBtn = document.getElementById('tts-btn-timer');
        if (timerBtn) timerBtn.addEventListener('click', cycleTTSSleepTimer);

        const closeBtn = document.getElementById('tts-btn-close');
        if (closeBtn) closeBtn.addEventListener('click', stopTTS);

        window.addEventListener('beforeunload', stopTTS);
    }

    // ===== 13. 事件监听绑定 =====
    function bindEvents() {
        window.addEventListener('lanmao-trim-memory', trimReaderMemory);
        window.addEventListener('lanmao-pane-visibility', event => {
            if (event.detail?.active === false) trimReaderMemory();
        });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) trimReaderMemory();
        });
        // 触控热区感应 (左25%上一页 / 中50%菜单 / 右25%下一页)
        let hasSwiped = false;
        let lastTouchTapAt = 0;

        const zonePrev = document.getElementById('zone-prev');
        const zoneMenu = document.getElementById('zone-menu');
        const zoneNext = document.getElementById('zone-next');

        // 鼠标点击仍走热区；触屏点按由手势状态机统一处理，随后浏览器补发的 click 在这里去重
        const onZoneClick = (action) => () => {
            if (hasSwiped || Date.now() - lastTouchTapAt < 320) return;
            action();
        };
        if (zonePrev) zonePrev.addEventListener('click', onZoneClick(() => prevPage()));
        if (zoneMenu) zoneMenu.addEventListener('click', onZoneClick(() => toggleMenu()));
        if (zoneNext) zoneNext.addEventListener('click', onZoneClick(() => nextPage()));

        // ===== 触控手势状态机（reader-gesture.js）：IDLE / SWIPING / SELECTING / DRAGGING_ROCKER / MENU_ACTIVE =====
        const stage = document.getElementById('reader-stage');
        const viewport = document.getElementById('reader-viewport');
        const content = document.getElementById('reader-content');

        // PDF 两侧点按、滑动与缩放归 PDF 组件处理，中间区域唤起阅读器菜单。
        const pdfWrap = document.getElementById('pdf-wrap');
        pdfWrap?.addEventListener('click', event => {
            if (!state.isPdfMode || event.defaultPrevented || event.target.closest('button,input,a,select,textarea')) return;
            if (!state.pdfRenderPending && !event.target.matches('canvas')) return;
            const bounds = (state.pdfRenderPending ? pdfWrap : event.target).getBoundingClientRect();
            const position = (event.clientX - bounds.left) / bounds.width;
            if (position >= 0.3 && position <= 0.7) toggleMenu();
        });

        if (stage && viewport && content) {
            const gestureEnabled = () => {
                if (state.isPdfMode) return false;
                if (isFlipping || stage.classList.contains('waiting-for-chapter')) return false;
                if (state.openPageFlipInstance) return false;
                if (state.highlightMode) return false; // 划线模式沿用原生文字选择，暂不介入
                return true;
            };

            let initialBaseOffset = 0;
            let cachedColWidth = 360;
            let rafPending = false;
            let currentEffectiveDelta = 0;
            let swipeActive = false;
            let swipeWillChangeTimer = null;

            if (window.ReaderGesture) {
                const machine = new window.ReaderGesture.GestureMachine({
                    isEnabled: gestureEnabled,
                    isSwipeEnabled: () => state.settings.mode !== 'scroll',
                    slopPx: 14,
                    swipeMaxY: 22,
                    swipeRatio: 1.8,
                    tapMaxMs: 450,
                    onTap: (zone) => {
                        lastTouchTapAt = Date.now();
                        if (state.settings.mode === 'scroll') {
                            toggleMenu();
                            return;
                        }
                        if (zone === 'prev') prevPage();
                        else if (zone === 'next') nextPage();
                        else toggleMenu();
                    },
                    onSwipeStart: () => {
                        if (state.isPdfMode || state.settings.mode === 'scroll') return;
                        clearTimeout(swipeWillChangeTimer);
                        swipeWillChangeTimer = null;
                        swipeActive = true;
                        content.style.transition = 'none';
                        content.style.willChange = 'transform';
                        // 只在滑动开始时读取一次几何数据，避免 touchmove 中反复触发强制回流
                        cachedColWidth = viewport.clientWidth || 360;
                        const colGap = window.innerWidth >= 900 ? 60 : 48;
                        initialBaseOffset = (state.currentPage - 1) * (cachedColWidth + colGap);
                        currentEffectiveDelta = 0;
                    },
                    onSwipeMove: (dx) => {
                        if (state.isPdfMode) return;
                        let effectiveDelta = dx;
                        // 边界阻尼
                        if (state.currentPage === 1 && dx > 0 && state.currentChapterIndex === 0) {
                            effectiveDelta = dx * 0.22;
                        } else if (state.currentPage === state.totalPages && dx < 0 && state.currentChapterIndex >= (state.currentBook?.chapters.length || 1) - 1) {
                            effectiveDelta = dx * 0.22;
                        }
                        currentEffectiveDelta = effectiveDelta;
                        if (!rafPending) {
                            rafPending = true;
                            requestAnimationFrame(() => {
                                if (swipeActive) {
                                    content.style.transform = `translate3d(-${initialBaseOffset - currentEffectiveDelta}px, 0, 0)`;
                                }
                                rafPending = false;
                            });
                        }
                    },
                    onSwipeEnd: (dx, cancelled) => {
                        if (state.isPdfMode) {
                            swipeActive = false;
                            hasSwiped = true;
                            setTimeout(() => { hasSwiped = false; }, 240);
                            const threshold = 35;
                            if (!cancelled && dx < -threshold) {
                                nextPage();
                            } else if (!cancelled && dx > threshold) {
                                prevPage();
                            }
                            return;
                        }
                        swipeActive = false;
                        clearTimeout(swipeWillChangeTimer);
                        swipeWillChangeTimer = setTimeout(() => {
                            swipeWillChangeTimer = null;
                            if (!swipeActive) content.style.willChange = '';
                        }, 260);
                        // 标记已滑动，防止随后的 click 误开菜单
                        hasSwiped = true;
                        setTimeout(() => { hasSwiped = false; }, 240);
                        const threshold = Math.min(50, Math.max(28, cachedColWidth * 0.1));
                        if (!cancelled && dx < -threshold) {
                            nextPage();
                        } else if (!cancelled && dx > threshold) {
                            prevPage();
                        } else {
                            content.style.transition = 'transform 0.18s cubic-bezier(0.25, 1, 0.5, 1)';
                            content.style.transform = `translate3d(-${initialBaseOffset}px, 0, 0)`;
                        }
                    },
                    onDismissSelection: () => {
                        const sel = window.getSelection ? window.getSelection() : null;
                        if (sel && sel.removeAllRanges) sel.removeAllRanges();
                    }
                });
                window.ReaderGesture.attach(stage, machine, { contentEl: content });
                state.gestureMachine = machine;
            }

            // 电脑端鼠标横向拖拽翻页（简化版：松手时判定，无跟手动画）
            let mouseX = null;
            let mouseY = 0;
            stage.addEventListener('mousedown', (e) => {
                if (e.button !== 0 || !gestureEnabled()) return;
                if (e.target && e.target.closest && e.target.closest('button, a, input, .reader-topbar, .reader-bottombar, .reader-drawer')) return;
                mouseX = e.clientX;
                mouseY = e.clientY;
            });
            window.addEventListener('mouseup', (e) => {
                if (mouseX === null) return;
                const dx = e.clientX - mouseX;
                const dy = e.clientY - mouseY;
                mouseX = null;
                if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.25) {
                    hasSwiped = true;
                    setTimeout(() => { hasSwiped = false; }, 240);
                    if (dx < 0) nextPage(); else prevPage();
                }
            });
        }

        // 供 Android 原生 WebView 或外部控制器调用的音量键翻页桥梁
        window.__lanmaoVolumeKey = function(keyName) {
            if (!state.settings.volumeKeyEnabled) return false;
            if (state.activeView !== 'reader') return false;
            // 弹窗或抽屉打开时，阻止翻页以避免误触
            if (state.chapterLayout || state.pdfRenderPending || document.querySelector('dialog[open]') ||
                document.querySelector('.reader-drawer:not([hidden])')) return false;
            if (keyName === 'VolumeDown' || keyName === 25 || keyName === 174) {
                nextPage();
                return true;
            } else if (keyName === 'VolumeUp' || keyName === 24 || keyName === 175) {
                prevPage();
                return true;
            }
            return false;
        };

        // 连续长卷滚动模式下的滚动进度实时持久化与触控/点击唤起控制栏
        const readerVp = document.getElementById('reader-viewport');
        if (readerVp) {
            let scrollSaveTimer = null;
            let scrollFrame = 0;
            // 一帧之内只算一次：移动端惯性滑动的 scroll 事件能冲到 100Hz 以上，
            // 而这个回调既要读布局又要写页眉与进度条，逐事件执行等于把主线程绑死在滚动速率上。
            const runScrollPass = () => {
                scrollFrame = 0;
                if (!readerSessionActive || state.activeView !== 'reader' || state.settings.mode !== 'scroll' || state.chapterLayout || state.isPdfMode) return;
                // 笔趣阁同款无限连续长卷：接近底端自动加载下一章
                if (state.currentBook && Array.isArray(state.currentBook.chapters)) {
                    const totalCh = state.currentBook.chapters.length;
                    const scrollBottom = readerVp.scrollHeight - (readerVp.scrollTop + readerVp.clientHeight);
                    if (scrollBottom < 650 && state.scrollState.maxLoadedChapter < totalCh - 1 && !state.scrollState.isAppending) {
                        state.scrollState.isAppending = true;
                        const activeBook = state.currentBook;
                        const nextIdx = state.scrollState.maxLoadedChapter + 1;
                        const nextCh = activeBook.chapters[nextIdx];
                        const appendId = chapterRenderId;
                        const appendNextChapter = () => {
                            if (appendId !== chapterRenderId || !readerSessionActive || state.activeView !== 'reader') return;
                            const contentEl = document.getElementById('reader-content');
                            if (nextCh && contentEl && state.currentBook === activeBook && state.settings.mode === 'scroll') {
                                contentEl.appendChild(createScrollDivider(nextIdx, nextCh.title));

                                const sec = createScrollSection(nextCh, nextIdx);
                                if (sec) contentEl.appendChild(sec);

                                state.scrollState.maxLoadedChapter = nextIdx;
                                if (nextIdx === totalCh - 1) {
                                    const endCard = document.createElement('div');
                                    endCard.className = 'scroll-book-end-card';
                                    endCard.innerHTML = `
                                        <div class="end-card-icon">🎉</div>
                                        <div class="end-card-title">全书已完结</div>
                                        <div class="end-card-desc">恭喜你读完了整本书籍！</div>
                                    `;
                                    contentEl.appendChild(endCard);
                                }
                                if (sec) {
                                    applyChapterHighlights(sec);
                                    applySearchHighlights(sec);
                                }
                                pruneScrollWindow(contentEl, readerVp, 'top');
                                // 新章进文档后所有后续分区的顶边都变了，缓存必须作废重测。
                                invalidateScrollSections();
                                prefetchNextChapter(activeBook, nextIdx + 1);
                            }
                            state.scrollState.isAppending = false;
                        };
                        if (nextCh && nextCh._lazy && !Array.isArray(nextCh.content) && typeof bookDb !== 'undefined' && bookDb) {
                            ensureChapterLoaded(activeBook, nextIdx).then(appendNextChapter, () => {
                                if (appendId !== chapterRenderId || !readerSessionActive || state.currentBook !== activeBook) return;
                                state.scrollState.isAppending = false;
                                showToast('下一章暂时无法读取，请稍后重试或从目录打开。');
                            });
                        } else {
                            appendNextChapter();
                        }
                    }

                    if (readerVp.scrollTop < 320 && state.scrollState.minLoadedChapter > 0 && !state.scrollState.isPrepending) {
                        state.scrollState.isPrepending = true;
                        const activeBook = state.currentBook;
                        const prevIdx = state.scrollState.minLoadedChapter - 1;
                        const prevCh = activeBook.chapters[prevIdx];
                        const prependId = chapterRenderId;
                        const prependPrevChapter = () => {
                            const contentEl = document.getElementById('reader-content');
                            if (prependId === chapterRenderId && readerSessionActive && state.activeView === 'reader' &&
                                prevCh && contentEl && state.currentBook === activeBook && state.settings.mode === 'scroll' &&
                                prevIdx === state.scrollState.minLoadedChapter - 1) {
                                const prevScrollHeight = readerVp.scrollHeight;
                                const prevScrollTop = readerVp.scrollTop;
                                const frag = document.createDocumentFragment();
                                const sec = createScrollSection(prevCh, prevIdx);
                                if (sec) frag.appendChild(sec);
                                const nextTitle = activeBook.chapters[prevIdx + 1]?.title || `第 ${prevIdx + 2} 章`;
                                if (!contentEl.firstElementChild?.classList?.contains('scroll-chapter-divider')) {
                                    frag.appendChild(createScrollDivider(prevIdx + 1, nextTitle));
                                }
                                contentEl.insertBefore(frag, contentEl.firstChild);
                                const added = readerVp.scrollHeight - prevScrollHeight;
                                if (added > 0) readerVp.scrollTop = prevScrollTop + added;

                                state.scrollState.minLoadedChapter = prevIdx;
                                if (sec) {
                                    applyChapterHighlights(sec);
                                    applySearchHighlights(sec);
                                }
                                pruneScrollWindow(contentEl, readerVp, 'bottom');
                                invalidateScrollSections();
                                if (prevIdx > 0) prefetchNextChapter(activeBook, prevIdx - 1);
                            }
                            if (prependId === chapterRenderId) state.scrollState.isPrepending = false;
                        };
                        if (prevCh && prevCh._lazy && !Array.isArray(prevCh.content) && typeof bookDb !== 'undefined' && bookDb) {
                            ensureChapterLoaded(activeBook, prevIdx).then(prependPrevChapter, () => {
                                if (prependId !== chapterRenderId || !readerSessionActive || state.currentBook !== activeBook) return;
                                state.scrollState.isPrepending = false;
                                showToast('上一章暂时无法读取，请稍后重试或从目录打开。');
                            });
                        } else {
                            prependPrevChapter();
                        }
                    }

                    // 根据视口滚动高度智能识别当前正在阅读的章节并更新页眉与目录高亮
                    const contentEl = document.getElementById('reader-content');
                    if (contentEl) {
                        let activeSectionIdx = state.currentChapterIndex;
                        const triggerY = readerVp.scrollTop + readerVp.clientHeight * 0.3;
                        if (scrollSections.dirty) measureScrollSections(contentEl);
                        const hit = findScrollSectionIndex(scrollSections.tops, triggerY);
                        if (hit >= 0) activeSectionIdx = scrollSections.indexes[hit];
                        if (activeSectionIdx !== state.currentChapterIndex) {
                            state.currentChapterIndex = activeSectionIdx;
                            const headerChapter = document.getElementById('reader-header-chapter');
                            if (headerChapter && state.currentBook.chapters[activeSectionIdx]) {
                                headerChapter.textContent = state.currentBook.chapters[activeSectionIdx].title;
                            }
                            highlightActiveToc();
                            updateChapterNavButtons();
                        }
                    }
                }

                updateFooterInfo({ skipBookmark: !state.menuVisible });
                updateSlider();
                clearTimeout(scrollSaveTimer);
                const saveId = chapterRenderId;
                scrollSaveTimer = setTimeout(() => {
                    if (saveId === chapterRenderId) saveProgress();
                }, 120);
            };
            readerVp.addEventListener('scroll', () => {
                if (state.settings.mode !== 'scroll') return;
                if (scrollFrame) return;
                scrollFrame = requestAnimationFrame(runScrollPass);
            }, { passive: true });

            // 滚动模式下直接为视口绑定轻触兜底，确保移动触屏与鼠标均能即刻呼出或隐藏控制栏
            readerVp.addEventListener('click', (e) => {
                if (state.settings.mode !== 'scroll') return;
                if (Date.now() - lastTouchTapAt < 400) return;
                if (e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, dialog, mark')) return;
                const sel = window.getSelection ? window.getSelection() : null;
                if (sel && sel.toString().trim().length > 0) return;
                toggleMenu();
            });
        }

        // 键盘按键翻页支持
        document.addEventListener('keydown', (e) => {
            if (state.activeView !== 'reader' || document.querySelector('dialog[open]')) return;
            if (document.querySelector('.reader-drawer:not([hidden])')) {
                if (e.key === 'Escape' && !e.isComposing) {
                    e.preventDefault();
                    closeAllDrawers();
                }
                return;
            }
            if (e.target.closest?.('input, textarea, select, button, [contenteditable="true"]')) return;
            if (e.key !== 'Escape' && (state.chapterLayout || state.pdfRenderPending)) return;
            if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
            if (state.isPdfMode && state.pdfFlipInstance) {
                const pdf = state.pdfFlipInstance;
                const actions = new Map([
                    ['Home', 'first'], ['End', 'last'], ['+', 'zoomIn'], ['=', 'zoomIn'],
                    ['-', 'zoomOut'], ['f', 'toggleFullscreen'], ['F', 'toggleFullscreen'],
                ]);
                if (actions.has(e.key)) {
                    e.preventDefault();
                    pdf[actions.get(e.key)]();
                    return;
                }
                if (e.key === 'Escape' && document.fullscreenElement) document.exitFullscreen?.();
            }
            // 手机硬件音量键翻页（用户在设置抽屉中主动开启）
            if (state.settings.volumeKeyEnabled) {
                const isVolDown = e.key === 'AudioVolumeDown' || e.key === 'VolumeDown' || e.code === 'AudioVolumeDown' || e.keyCode === 174;
                const isVolUp = e.key === 'AudioVolumeUp' || e.key === 'VolumeUp' || e.code === 'AudioVolumeUp' || e.keyCode === 175;

                if (isVolDown) {
                    e.preventDefault();
                    e.stopPropagation();
                    nextPage();
                    return;
                }
                if (isVolUp) {
                    e.preventDefault();
                    e.stopPropagation();
                    prevPage();
                    return;
                }
            }

            if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') {
                e.preventDefault();
                nextPage();
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') {
                e.preventDefault();
                prevPage();
            } else if (e.key === 'Escape') {
                closeAllDrawers();
                hideMenu();
            }
        });

        // 底部进度条拖动
        const slider = document.getElementById('reader-page-slider');
        if (slider) {
            slider.addEventListener('input', (e) => {
                // PDF 松手后再提交，避免拖动期间排队播放每个经过的页码。
                if (state.isPdfMode || state.chapterLayout) return;
                if (state.settings.mode === 'scroll') {
                    const vp = document.getElementById('reader-viewport');
                    if (vp) {
                        const pct = Number(e.target.value) / 100;
                        const maxScroll = vp.scrollHeight - vp.clientHeight;
                        vp.scrollTop = Math.round(maxScroll * pct);
                        updateFooterInfo();
                    }
                    return;
                }
                goToPage(Number(e.target.value));
            });
            slider.addEventListener('change', () => {
                if (state.isPdfMode) {
                    goToPage(Number(slider.value));
                    return;
                }
                saveProgress();
            });
        }

        // 章节切换按钮
        const prevChapterBtn = document.getElementById('reader-prev-chapter');
        const nextChapterBtn = document.getElementById('reader-next-chapter');
        if (prevChapterBtn) {
            prevChapterBtn.addEventListener('click', () => {
                if (state.isPdfMode) {
                    prevPage();
                    return;
                }
                if (state.currentChapterIndex > 0) {
                    goToChapter(state.currentChapterIndex - 1, 1);
                }
            });
        }
        if (nextChapterBtn) {
            nextChapterBtn.addEventListener('click', () => {
                if (state.isPdfMode) {
                    nextPage();
                    return;
                }
                if (state.currentBook && state.currentChapterIndex < state.currentBook.chapters.length - 1) {
                    goToChapter(state.currentChapterIndex + 1, 1);
                }
            });
        }

        // 顶部工具栏快捷按钮


        const bookmarkTopBtn = document.getElementById('reader-btn-bookmark');
        if (bookmarkTopBtn) {
            bookmarkTopBtn.addEventListener('click', toggleBookmark);
        }

        const tabBtnToc = document.getElementById('tab-btn-toc');
        if (tabBtnToc) {
            tabBtnToc.addEventListener('click', () => switchTocTab('toc'));
        }

        const tabBtnBm = document.getElementById('tab-btn-bookmarks');
        if (tabBtnBm) {
            tabBtnBm.addEventListener('click', () => switchTocTab('bookmarks'));
        }

        bindHighlightEvents();
        initTTSControls();

        const importTopBtn = document.getElementById('reader-import-btn');
        if (importTopBtn) {
            importTopBtn.addEventListener('click', () => openDrawer('drawer-bookshelf'));
        }

        const settingsTopBtn = document.getElementById('reader-btn-settings');
        if (settingsTopBtn) {
            settingsTopBtn.addEventListener('click', () => openDrawer('drawer-settings'));
        }

        // 底部 Dock 按钮
        const btnToc = document.getElementById('reader-btn-toc');
        if (btnToc) btnToc.addEventListener('click', () => openDrawer('drawer-toc'));

        const btnModeToggle = document.getElementById('reader-btn-mode-toggle');
        if (btnModeToggle) btnModeToggle.addEventListener('click', toggleReadingMode);

        const btnThemes = document.getElementById('reader-btn-themes');
        if (btnThemes) btnThemes.addEventListener('click', () => openDrawer('drawer-settings'));

        // 系统返回与上下工具栏共用同一个书架入口。
        function backToShelf() {
            if (window.history.state?.view === 'reader') window.history.back();
            else switchView('bookshelf');
        }
        document.getElementById('reader-btn-bookshelf')?.addEventListener('click', backToShelf);
        document.getElementById('btn-back-to-shelf')?.addEventListener('click', backToShelf);

        // 正文区域不再无条件拦截 contextmenu：Android 长按选区依赖它；滑页与拖动控件时的拦截由 reader-gesture.js 负责
        document.querySelectorAll('.touch-zone').forEach(z => {
            z.addEventListener('contextmenu', (e) => e.preventDefault());
        });

        // 我的书架大厅交互逻辑 (恢复该书专属进度)
        const shelfGrid = document.getElementById('shelf-books-grid');
        if (shelfGrid) {
            shelfGrid.addEventListener('click', (e) => {
                const remove = e.target.closest('.card-delete-btn');
                if (remove) {
                    e.stopPropagation();
                    confirmDeleteCustomBook(remove.dataset.deleteBook);
                    return;
                }
                const card = e.target.closest('.book-card-item');
                if (card && card.dataset.book) {
                    const bookId = card.dataset.book;
                    const bookProg = loadBookProgress(bookId);
                    switchView('reader', bookId, bookProg?.chapterIndex ?? 0, bookProg?.page ?? 1);
                }
            });
            shelfGrid.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    if (e.target.closest('.card-delete-btn') || e.target.closest('button')) return;
                    const card = e.target.closest('.book-card-item');
                    if (card && card.dataset.book) {
                        e.preventDefault();
                        card.click();
                    }
                }
            });
        }

        // 书架即时搜索与过滤
        initShelfSearch();

        // 正文全文检索与上下文跳转系统
        initInBookSearch();

        // 书架备份导出与恢复
        const btnExportBackup = document.getElementById('shelf-btn-export-backup');
        if (btnExportBackup) {
            btnExportBackup.addEventListener('click', async () => {
                try { await exportBookshelfBackup(); }
                catch (_) { showToast('导出未完成，请检查本机存储后重试。'); }
            });
        }
        const inputImportBackup = document.getElementById('shelf-backup-file-input');
        if (inputImportBackup) {
            inputImportBackup.addEventListener('change', (e) => {
                const file = e.target.files && e.target.files[0];
                if (file) importBookshelfBackup(file);
                inputImportBackup.value = '';
            });
        }

        // 书架本地文件选择与拖拽导入
        for (const id of ['shelf-file-input', 'shelf-quick-file']) {
            const shelfFileInput = document.getElementById(id);
            if (!shelfFileInput) continue;
            shelfFileInput.addEventListener('change', (e) => {
                const file = e.target.files && e.target.files[0];
                if (file) handleLocalFileInput(file);
                shelfFileInput.value = '';
            });
        }

        const shelfDropZone = document.getElementById('shelf-drop-zone');
        if (shelfDropZone) {
            ['dragenter', 'dragover'].forEach(name => {
                shelfDropZone.addEventListener(name, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    shelfDropZone.classList.add('dragover');
                });
            });
            ['dragleave', 'drop'].forEach(name => {
                shelfDropZone.addEventListener(name, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    shelfDropZone.classList.remove('dragover');
                });
            });
            shelfDropZone.addEventListener('drop', (e) => {
                const files = e.dataTransfer && e.dataTransfer.files;
                if (files && files.length > 0) {
                    handleLocalFileInput(files[0]);
                }
            });
        }

        // 书架主题轮换按钮
        const shelfThemeBtn = document.getElementById('shelf-theme-btn');
        if (shelfThemeBtn) {
            shelfThemeBtn.addEventListener('click', () => {
                const themes = ['parchment', 'green', 'white', 'dark'];
                const currentIndex = themes.indexOf(state.settings.theme);
                const nextTheme = themes[(currentIndex + 1) % themes.length];
                state.settings.theme = nextTheme;
                saveSettings();
                applySettings();
                showToast(`已切换主题：${nextTheme === 'parchment' ? '羊皮纸' : nextTheme === 'green' ? '护眼绿' : nextTheme === 'white' ? '纯白' : '夜间黑'}`);
            });
        }

        const btnFullscreen = document.getElementById('reader-btn-fullscreen');
        if (btnFullscreen) btnFullscreen.addEventListener('click', toggleFullscreen);

        // 抽屉关闭按钮
        const closeToc = document.getElementById('close-toc');
        if (closeToc) closeToc.addEventListener('click', closeAllDrawers);

        const closeSettings = document.getElementById('close-settings');
        if (closeSettings) closeSettings.addEventListener('click', closeAllDrawers);

        const closeBookshelf = document.getElementById('close-bookshelf');
        if (closeBookshelf) closeBookshelf.addEventListener('click', closeAllDrawers);

        // 背景遮罩点击关闭
        const backdrop = document.getElementById('reader-backdrop');
        if (backdrop) backdrop.addEventListener('click', closeAllDrawers);

        // 背景色主题切换
        document.querySelectorAll('.theme-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const theme = chip.dataset.theme;
                if (theme) {
                    state.settings.theme = theme;
                    applySettings();
                    saveSettings();
                }
            });
        });

        // 字号缩放
        const btnFontDec = document.getElementById('btn-font-dec');
        const btnFontInc = document.getElementById('btn-font-inc');
        if (btnFontDec) {
            btnFontDec.addEventListener('click', () => {
                if (state.isPdfMode) {
                    showToast('📑 PDF 文档为固定画册版式，双击或双指可缩放画面', 2500);
                    return;
                }
                if (state.settings.fontSize > 14) {
                    state.settings.fontSize -= 1;
                    applySettings();
                    saveSettings();
                    if (state.activeView === 'reader') {
                        renderChapter(state.currentChapterIndex, state.currentPage);
                    }
                }
            });
        }
        if (btnFontInc) {
            btnFontInc.addEventListener('click', () => {
                if (state.isPdfMode) {
                    showToast('📑 PDF 文档为固定画册版式，双击或双指可缩放画面', 2500);
                    return;
                }
                if (state.settings.fontSize < 28) {
                    state.settings.fontSize += 1;
                    applySettings();
                    saveSettings();
                    if (state.activeView === 'reader') {
                        renderChapter(state.currentChapterIndex, state.currentPage);
                    }
                }
            });
        }

        // 正文行距切换
        document.querySelectorAll('#line-height-chips .setting-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const lh = Number(chip.dataset.lh);
                if (lh) {
                    state.settings.lineHeight = lh;
                    applySettings();
                    saveSettings();
                    if (state.activeView === 'reader') {
                        renderChapter(state.currentChapterIndex, state.currentPage);
                    }
                }
            });
        });

        // 段落间距切换
        document.querySelectorAll('#para-spacing-chips .setting-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const ps = chip.dataset.ps;
                if (ps) {
                    state.settings.paraSpacing = ps;
                    applySettings();
                    saveSettings();
                    if (state.activeView === 'reader') {
                        renderChapter(state.currentChapterIndex, state.currentPage);
                    }
                }
            });
        });

        // 版心宽度切换
        document.querySelectorAll('#page-width-chips .setting-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const width = chip.dataset.width;
                if (width) {
                    state.settings.pageWidth = width;
                    applySettings();
                    saveSettings();
                    if (state.activeView === 'reader') {
                        renderChapter(state.currentChapterIndex, state.currentPage);
                    }
                }
            });
        });

        // 一键恢复默认排版
        const btnResetTypo = document.getElementById('btn-reset-typography');
        if (btnResetTypo) {
            btnResetTypo.addEventListener('click', () => {
                state.settings.fontSize = 18;
                state.settings.lineHeight = 1.8;
                state.settings.paraSpacing = '1.0em';
                state.settings.pageWidth = '840px';
                state.settings.fontFamily = 'system';
                applySettings();
                saveSettings();
                if (state.activeView === 'reader') {
                    renderChapter(state.currentChapterIndex, state.currentPage);
                }
                showToast('🔄 已恢复排版默认值');
            });
        }

        // 字体风格切换
        document.querySelectorAll('.font-family-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                if (state.isPdfMode) {
                    showToast('📑 PDF 文档字体由原文档固化，不支持调整字体', 2500);
                    return;
                }
                const font = chip.dataset.font;
                if (font) {
                    state.settings.fontFamily = font;
                    applySettings();
                    saveSettings();
                    if (state.activeView === 'reader' && state.openPageFlipInstance) {
                        renderChapter(state.currentChapterIndex, state.currentPage);
                    }
                }
            });
        });

        // 翻页动效模式切换
        document.querySelectorAll('.flip-anim-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                if (state.isPdfMode) {
                    showToast('📑 PDF 使用固定版面，支持手势翻页与双指缩放', 2800);
                    return;
                }
                const anim = chip.dataset.anim;
                if (anim) {
                    state.settings.animMode = anim;
                    state.settings.mode = anim === 'scroll' ? 'scroll' : 'flip';
                    applySettings();
                    saveSettings();
                    if (state.activeView === 'reader' && !state.isPdfMode) {
                        renderChapter(state.currentChapterIndex, state.currentPage);
                    }
                    const descMap = {
                        curl: '🍃 已开启 3D 拟真书卷翻页',
                        slide: '📱 已开启微信读书平滑滑动',
                        cover: '📖 已开启仿真纸张覆盖滑页',
                        scroll: '📜 已开启连续长卷滚动'
                    };
                    showToast(descMap[anim] || '已更新翻页动效');
                }
            });
        });

        // 翻页纸张音效切换
        const btnSound = document.getElementById('btn-toggle-sound');
        if (btnSound) {
            btnSound.addEventListener('click', () => {
                state.settings.soundEnabled = !state.settings.soundEnabled;
                applySettings();
                saveSettings();
                if (state.settings.soundEnabled) {
                    playPaperRustleSound();
                    showToast('🔊 翻页纸张沙沙声已开启');
                } else {
                    showToast('🔇 翻页音效已静音');
                }
            });
        }

        // 手机硬件音量键翻页切换 (增加浏览器拦截说明)
        const btnVolumeFlip = document.getElementById('btn-toggle-volume-flip');
        if (btnVolumeFlip) {
            btnVolumeFlip.addEventListener('click', () => {
                state.settings.volumeKeyEnabled = !state.settings.volumeKeyEnabled;
                applySettings();
                saveSettings();
                if (state.settings.volumeKeyEnabled) {
                    showToast('📱 已开启音量键翻页（可通过手机物理音量键轻按翻页）', 3200);
                } else {
                    showToast('已关闭音量键翻页');
                }
            });
        }

        // 内置书籍选择
        document.querySelectorAll('.shelf-book-item').forEach(item => {
            item.addEventListener('click', () => {
                const bookKey = item.dataset.book;
                if (bookKey && state.books[bookKey]) {
                    loadBook(bookKey, 0, 1);
                    closeAllDrawers();
                    showToast(`已打开《${state.books[bookKey].title}》`);
                }
            });
        });

        // 本地文件导入
        const fileInput = document.getElementById('file-input');
        if (fileInput) {
            fileInput.addEventListener('change', (e) => {
                const file = e.target.files && e.target.files[0];
                if (file) handleLocalFileInput(file);
                fileInput.value = '';
            });
        }

        // 文件拖拽导入
        const dropZone = document.getElementById('drop-zone');
        if (dropZone) {
            ['dragenter', 'dragover'].forEach(name => {
                dropZone.addEventListener(name, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dropZone.style.borderColor = 'var(--r-accent)';
                    dropZone.style.background = 'rgba(0, 113, 227, 0.08)';
                });
            });
            ['dragleave', 'drop'].forEach(name => {
                dropZone.addEventListener(name, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dropZone.style.borderColor = '';
                    dropZone.style.background = '';
                });
            });
            dropZone.addEventListener('drop', (e) => {
                const files = e.dataTransfer && e.dataTransfer.files;
                if (files && files.length > 0) {
                    handleLocalFileInput(files[0]);
                }
            });
        }

        // 视口尺寸调整与屏幕旋转时自适应段落锚定重新排版
        let resizeTimer = null;
        const handleViewportResize = () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                invalidateScrollSections();
                updatePaginationMetrics(true);
            }, 100);
        };
        window.addEventListener('resize', handleViewportResize);
        window.addEventListener('orientationchange', handleViewportResize);
        if (window.screen && window.screen.orientation) {
            window.screen.orientation.addEventListener('change', handleViewportResize);
        }

        // 跨标签页书签同步：别的标签页增删书签后，本标签页同步刷新列表与状态。
        let shelfFrame = 0;
        function syncAnnotations(e) {
            if (!readerSessionActive || !readerUserId || (e.storageArea && e.storageArea !== window.localStorage)) return;
            const suffix = ':account:' + encodeURIComponent(readerUserId);
            if (state.activeView === 'bookshelf' && (!e.key || e.key === STORAGE_KEY_PROGRESS + suffix || e.key === STORAGE_KEY_BOOK_PROGRESS + suffix)) {
                if (!shelfFrame) shelfFrame = requestAnimationFrame(() => {
                    shelfFrame = 0;
                    if (readerSessionActive && state.activeView === 'bookshelf') refreshBookshelf();
                });
            }
            if (!e.key || e.key === STORAGE_KEY_HIGHLIGHTS + suffix) {
                if (loadHighlights()) {
                    updateHighlightCountBadge();
                    renderHighlightsList();
                    applyChapterHighlights();
                    if (state.searchSession) applySearchHighlights();
                }
            }
            if (!e.key || e.key === STORAGE_KEY_BOOKMARKS + suffix) {
                loadBookmarks();
                updateBookmarkCountBadge();
                updateBookmarkButtonState();
                renderBookmarksList();
            }
        }
        window.addEventListener('storage', syncAnnotations);
        window.addEventListener('pageshow', event => { if (event.persisted) syncAnnotations(event); });
        window.addEventListener('lanmao-reader-toast', (e) => {
            if (!readerSessionActive) return;
            const detail = e?.detail;
            const message = detail && typeof detail.message === 'string' ? detail.message : '';
            if (!message) return;
            const duration = Number.isFinite(Number(detail.duration)) ? Number(detail.duration) : 4200;
            const onAction = typeof detail.onAction === 'function' ? detail.onAction : null;
            const actionLabel = typeof detail.actionLabel === 'string' && detail.actionLabel ? detail.actionLabel : '撤销';
            const toast = document.getElementById('reader-toast');
            if (!toast) return;
            if (!onAction) {
                showToast(message, duration);
                return;
            }
            if (toast._timer) clearTimeout(toast._timer);
            if (toast._hideTimer) clearTimeout(toast._hideTimer);
            toast.textContent = '';
            const span = document.createElement('span');
            span.textContent = message;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'reader-toast-action';
            btn.textContent = actionLabel;
            btn.addEventListener('click', () => {
                toast.classList.remove('visible', 'has-action');
                toast.hidden = true;
                if (toast._timer) clearTimeout(toast._timer);
                if (toast._hideTimer) clearTimeout(toast._hideTimer);
                onAction();
            }, {once: true});
            toast.append(span, btn);
            toast.classList.add('has-action');
            toast.hidden = false;
            requestAnimationFrame(() => {
                toast.classList.add('visible');
            });
            toast._timer = setTimeout(() => {
                toast.classList.remove('visible');
                toast._hideTimer = setTimeout(() => {
                    toast.classList.remove('has-action');
                    toast.hidden = true;
                }, 250);
            }, duration);
        });
    }

    // ===== 13.5 浏览器历史与手机侧滑返回手势监听 (SPA 核心路由回退支持) =====
    window.addEventListener('popstate', (e) => {
        // 跨页历史由外壳接管。阅读器自己的历史仍负责关闭抽屉、回书架。
        if (e.state?.shellKey || (window.__lanmaoShellApi && !/^\/reader(?:\.html)?\/?$/.test(location.pathname))) return;
        // 1. 若当前有任何抽屉打开（目录/排版设置/导入），系统返回优先收起抽屉，不退出书籍
        const openDrawerEl = document.querySelector('.reader-drawer:not([hidden])');
        if (openDrawerEl) {
            closeAllDrawers();
            return;
        }

        // 2. 若顶部/底部控制栏当前处于显示状态，顺带关闭控制栏
        if (state.menuVisible) {
            hideMenu();
        }

        // 3. 根据历史栈状态切换视图
        const hist = e.state;
        if (hist && hist.view === 'reader' && hist.bookId) {
            switchView('reader', hist.bookId, undefined, undefined, false);
        } else if (hist && hist.view === 'bookshelf') {
            switchView('bookshelf', null, null, null, false);
        } else {
            // 兜底：退到初始根页面时，如果在阅读界面，平滑回退至书架大厅，避免直接跳转外部网站首页
            if (state.activeView === 'reader') {
                switchView('bookshelf', null, null, null, false);
            }
        }
    });


    // ===== 14. 初始化流程 =====
    function init() {
        loadSavedSettings();
        loadBookmarks();
        loadHighlights();
        applySettings();
        bindEvents();

        // 1. 捕获初始地址栏目标，避免在 IndexedDB 异步读取完成前被初始书架路由改写抹除
        function resolveRequestedBook(params) {
            if (!params.get('book') && params.get('view') === 'read') {
                params.set('book', loadSavedProgress()?.bookId || 'prince');
            }
            return params.get('book');
        }
        const initialParams = new URLSearchParams(window.location.search);
        const initialBook = resolveRequestedBook(initialParams);
        let latestTarget = initialParams;
        let renderedTarget = null;
        let initialViewReady = false;

        function openRequestedBook(bookParam, params) {
            const bookProg = loadBookProgress(bookParam);
            const chapter = parseInt(params.get('chapter'), 10);
            const page = parseInt(params.get('page'), 10);
            const targetChap = Number.isNaN(chapter) ? (bookProg?.chapterIndex ?? 0) : Math.max(0, chapter);
            const resumePage = targetChap === (bookProg?.chapterIndex ?? 0) ? (bookProg?.page ?? 1) : 1;
            const targetPg = Number.isNaN(page) ? resumePage : Math.max(1, page);
            switchView('reader', bookParam, targetChap, targetPg,
                params === initialParams && !params.has('shell') ? true : null);
            renderedTarget = params;
            const wantedMark = params.get('highlight');
            if (!wantedMark) return;
            const mark = getBookHighlights(bookParam).find(item => item.id === wantedMark);
            afterChapterReady(() => {
                if (!readerSessionActive || latestTarget !== params ||
                    state.currentBookId !== bookParam || state.activeView !== 'reader') return;
                if (mark) jumpToHighlight(mark);
                else showToast('这条划线已移除，可在本章查阅原文。');
            });
        }

        // 2. 同步加载本机离线书籍 (localStorage 快速镜像 + 异步 IndexedDB)
        initCustomBooksStorage(() => {
            finishCustomBooksLoad();
            if (!readerSessionActive || !initialViewReady) return;
            // 预热期间可能已切书。只允许最后一次直达请求消费异步读出的书籍。
            const targetBookId = latestTarget === initialParams
                ? initialBook || new URLSearchParams(window.location.search).get('book')
                : latestTarget.get('book');
            if (!targetBookId) return;
            const targetBook = state.books[targetBookId];
            if (!targetBook) {
                showToast('未能从当前设备读取这本书，请检查书架或重新导入。');
                return;
            }
            const waitingForPdf = targetBook.format === 'pdf' && !state.pdfFlipInstance &&
                state.activeView === 'reader' && state.currentBookId === targetBookId;
            if (waitingForPdf || (renderedTarget !== latestTarget && state.currentBookId !== targetBookId)) {
                openRequestedBook(targetBookId, latestTarget);
            }
        });

        // 3. 检查 URL 参数是否有直接打开的书籍
        const bookParam = initialBook;
        if (bookParam && state.books[bookParam]) {
            // 直达模式：恢复该书独立进度，并在历史记录底栈保留书架
            try {
                if (!initialParams.has('shell')) {
                    const shelfUrl = new URL(window.location.href);
                    for (const key of ['book', 'view', 'chapter', 'page', 'sample', 'highlight']) shelfUrl.searchParams.delete(key);
                    window.history.replaceState({ view: 'bookshelf' }, '', shelfUrl.toString());
                }
            } catch (_) {}
            openRequestedBook(bookParam, initialParams);
        } else {
            // 默认展现“我的书架”总览大厅，书籍需从书架点击进入
            try {
                window.history.replaceState({ view: 'bookshelf' }, '', window.location.href);
            } catch (_) {}
            switchView('bookshelf', null, null, null, false);
        }
        initialViewReady = true;

        if (initialParams.get('sample')==='1' && state.currentBookId==='prince') {
            requestAnimationFrame(()=>requestAnimationFrame(()=>{
                const content=document.getElementById('reader-content'), paragraph=content?.querySelector('p');
                if(!paragraph || !readerSessionActive || latestTarget !== initialParams || state.currentBookId!=='prince')return;
                const dialog=document.createElement('dialog');
                dialog.className='review-editor';dialog.setAttribute('aria-label','试读一段');
                dialog.innerHTML='<h2>试读一段</h2><blockquote></blockquote><p>读完后，把想记住的一点写成明天的问题。</p><button type="button">划下这段，出一道题</button> <button type="button">继续阅读</button>';
                dialog.querySelector('blockquote').textContent=paragraph.textContent;
                const [make,skip]=dialog.querySelectorAll('button');
                skip.onclick=()=>dialog.close();dialog.onclose=()=>dialog.remove();
                make.onclick=async()=>{
                    make.disabled=true;
                    try{
                        const {openCardEditor}=await import('./lib/review-cards.mjs?v=20261229a');
                        if(!readerSessionActive||!dialog.open || !paragraph.isConnected)return;
                        const range=document.createRange();range.selectNodeContents(paragraph);
                        let mark=ReaderHighlight.createHighlightAnchor(range,content,{bookId:'prince',chapterIndex:state.currentChapterIndex});
                        if(!mark)throw Error();
                        const rows=getBookHighlights('prince');
                        const prior=rows.find(h=>h.exact===mark.exact && h.chapterIndex===mark.chapterIndex);
                        if(prior)mark=prior;
                        else{
                            const saved = await saveHighlights({kind:'add', bookId:'prince', mark});
                            if(!readerSessionActive || !dialog.open || !paragraph.isConnected)return;
                            if(!saved || saved.full)throw Error();
                            applyChapterHighlights();renderHighlightsList();
                        }
                        dialog.close();
                        openCardEditor(readerUserId,mark,state.currentBook.title,()=>readerSessionActive,showToast);
                    }catch{showToast('暂时无法保存试读划线，请重试。');make.disabled=false;}
                };
                document.body.append(dialog);dialog.showModal();
            }));
        }
        // 暴露宿主外壳直达切书/跳划线接口（保活复用无需重载页面）
        window.__lanmaoOpenReaderTarget = function (searchStr) {
            if (!readerSessionActive) return false;
            try {
                const params = new URLSearchParams(searchStr || '');
                if (params.get('sample') === '1') return false;
                const reqBook = resolveRequestedBook(params);
                if (!reqBook) return false;
                if (!state.books[reqBook] && state.dbLoaded) return false;
                latestTarget = params;
                // 大书只有 IndexedDB 中有正文，不重载整个阅读器，待读取完成后再打开。
                if (state.books[reqBook]) openRequestedBook(reqBook, params);
                return true;
            } catch (_) {
                return false;
            }
        };

        // 默认将控制栏隐藏，营造微信读书纯净沉浸感
        hideMenu();
    }

    function replaceTopLocation(url) {
        try {
            if (window.top && window.top !== window && window.top.location?.origin === window.location.origin) {
                window.top.location.replace(url);
                return;
            }
        } catch (_) {}
        window.location.replace(url);
    }

    async function startReader() {
        const pending = document.getElementById('reader-session-status');
        try {
            const [{getSupabase, getCachedSession}, {readerAccountKey, readerAccountStorage}, bookDbMod, records, progress] = await Promise.all([
                import('/lib/supabase-client.js'),
                import('/lib/reader-account.mjs?v=20261217a'),
                import('/lib/reader-book-db.mjs?v=20261217a').catch(() => null),
                import('/lib/reader-records.mjs?v=20261217a'),
                import('/lib/reader-progress.mjs?v=20261217a'),
            ]);
            calculateReadingProgress = progress.calculateReadingProgress;
            if (typeof calculateReadingProgress !== 'function') throw new Error('阅读进度模块不可用');
            const client = await getSupabase();
            const {data, error} = await getCachedSession({client});
            if (error) throw error;
            if (!data?.session?.user?.id) {
                let loc = window.location;
                try {
                    if (window.top && window.top !== window && window.top.location?.origin === window.location.origin) {
                        loc = window.top.location;
                    }
                } catch (_) {}
                const next = loc.pathname + loc.search + loc.hash;
                replaceTopLocation('/login.html?next=' + encodeURIComponent(next));
                return;
            }
            readerUserId = data.session.user.id;
            readerRecords = records;
            readerStorage = readerAccountStorage(window.localStorage, readerUserId);
            readerDatabaseName = readerAccountKey(LEGACY_DB_NAME, readerUserId);
            if (bookDbMod && typeof bookDbMod.createReaderBookDb === 'function') {
                hydrateStubBookFn = bookDbMod.hydrateStubBook;
                bookDb = bookDbMod.createReaderBookDb({dbName: readerDatabaseName});
            }
            const showReader = visible => document.body.toggleAttribute('data-reader-ready', visible);
            function endSession(signOut) {
                readerSessionActive = false;
                notifyReaderBookContext('bookshelf');
                readerWorkerClient?.dispose?.();
                document.querySelector('dialog.review-editor')?.close();
                document.getElementById('reader-copy-dialog')?.close();
                showReader(false);
                if (signOut) replaceTopLocation('/login.html');
                else window.location.reload();
            }
            client.auth.onAuthStateChange((event, session) => {
                if (!readerSessionActive) return;
                if (event === 'SIGNED_OUT' || (event === 'INITIAL_SESSION' && !session)) endSession(true);
                else if (session?.user?.id && session.user.id !== readerUserId) endSession(false);
            });
            window.addEventListener('pagehide', event => {
                if (event.persisted) showReader(false);
            });
            window.addEventListener('pageshow', async event => {
                if (!event.persisted || !readerSessionActive) return;
                try {
                    const latest = await client.auth.getSession();
                    if (latest.error) throw latest.error;
                    const id = latest.data?.session?.user?.id;
                    if (id !== readerUserId) endSession(!id);
                    else if (readerSessionActive) showReader(true);
                } catch (_) {
                    endSession(false);
                }
            });
            readerSessionActive = true;
            init();
            showReader(true);
            initLegacyBackup();
        } catch (_) {
            readerSessionActive = false;
            if (pending) pending.textContent = '暂时无法打开书架，请刷新重试或重新登录。';
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startReader);
    } else {
        startReader();
    }
})();
