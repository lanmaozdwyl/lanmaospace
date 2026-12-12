// 可选的本机验收。只用合成账号，拦截所有非回环请求，不读取生产站数据。
// 运行前准备干净的 dist、Playwright 和 Chrome，设置方式见 README。
import {strict as assert} from 'node:assert';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(root, process.argv[2] || 'dist');
if (!existsSync(resolve(dist, 'reader.html'))) throw new Error('需要先构建网站发布目录。');
const moduleUrl = process.env.PLAYWRIGHT_MODULE ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href : 'playwright';
const {chromium} = await import(moduleUrl);
const server = spawn(process.env.PYTHON || 'python', ['-u', '-m', 'http.server', '0', '--bind', '127.0.0.1', '--directory', dist], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
});
let browser;
const sdk = `
const user = {id: '00000000-0000-4000-8000-000000000001'};
const onAuth = new Set();
export function createClient() {
    window.fixture.clients++;
    window.fixture.signOut = () => { for (const listener of onAuth) listener('SIGNED_OUT', null); };
    const query = {
        select() { return this; }, eq() { return this; }, limit() { return this; },
        range() { return this; }, order() { return this; }, is() { return this; },
        maybeSingle: async () => ({data: null}),
        then(resolve) { resolve({data: [], error: null, count: 0}); },
    };
    return {
        auth: {
            async getSession() { window.fixture.sessions++; return {data: {session: {user}}}; },
            async getUser() { return {data: {user}}; },
            onAuthStateChange(fn) {
                onAuth.add(fn);
                return {data: {subscription: {unsubscribe: () => onAuth.delete(fn)}}};
            },
        },
        from() { return query; },
        async rpc(name, params) {
            if (name === 'ambient_track_quota') return {data: [{pending_deletions: 0}]};
            if (name === 'member_spaces') return {data: [{user_id: params.p_id,
                display_name: params.p_id === user.id ? '本人测试空间' : '另一位测试成员', bio: '', links: []}]};
            return {data: []};
        },
    };
}
`;

try {
    const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('本机网站启动超时')), 8000);
        let line = '';
        server.stdout.on('data', chunk => {
            line += chunk;
            const match = line.match(/port (\d+)/);
            if (match) { clearTimeout(timer); resolve(match[1]); }
        });
        server.once('error', err => { clearTimeout(timer); reject(err); });
        server.once('exit', () => { clearTimeout(timer); reject(new Error('本机 http.server 启动失败')); });
    });
    const origin = 'http://127.0.0.1:' + port;
    browser = await chromium.launch({headless: true, executablePath: process.env.CHROME_BIN || undefined});
    for (const [path, marker] of Object.entries({
        '/': 'home-primary-action', '/login.html': 'login-form', '/study/': 'study-main',
        '/reader.html': 'reader-audio-panel', '/space.html': 'space-form', '/memo.html': 'memo-sync-status',
        '/lib/ambient-blob-cache.mjs': 'createAudioBlobCache', '/lib/ambient-cloud.mjs': 'STALE_AUDIO_SESSION',
        '/lib/app-shell.mjs': 'getNavigationSummary', '/reader.js': 'showReadRetry',
        '/lib/core/navigation-assets.mjs': 'prefetchAllowed', '/lib/core/navigation-timing.mjs': 'createNavigationTiming',
        '/lib/supabase-client.js': 'canRetryRead', '/focus.js': '__lanmaoEnsureFocusHost',
    })) {
        const res = await fetch(origin + path);
        assert.equal(res.status, 200, path);
        assert.ok((await res.text()).includes(marker), path);
    }
    console.log('PASS http.server status + markers');
    async function scenario(name, width, run) {
        const context = await browser.newContext({
            viewport: {width, height: 820}, isMobile: width < 700, hasTouch: width < 700, serviceWorkers: 'block',
        });
        const errors = [];
        await context.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/memo-config.js') return route.fulfill({contentType: 'application/javascript',
                body: 'window.LANMAO_MEMO_CONFIG={url:"https://fixture.supabase.co",anonKey:"x".repeat(24)}'});
            if (url.pathname === '/lib/vendor/supabase-js-2.39.0.mjs') {
                return route.fulfill({contentType: 'application/javascript', body: sdk});
            }
            return route.continue();
        });
        await context.addInitScript(() => {
            window.fixture = {clients: 0, sessions: 0, timerStarts: 0, stores: []};
            const interval = window.setInterval;
            window.setInterval = function (callback, ms, ...args) {
                if (ms === 1000 && callback.name === 'pulse') window.fixture.timerStarts++;
                return interval(callback, ms, ...args);
            };
            const getAll = IDBObjectStore.prototype.getAll;
            IDBObjectStore.prototype.getAll = function (...args) {
                window.fixture.stores.push(this.name);
                return getAll.apply(this, args);
            };
        });
        const page = await context.newPage();
        page.on('pageerror', e => errors.push(e.message));
        page.setDefaultTimeout(10000);
        const open = async path => {
            const result = await page.goto(origin + path);
            assert.equal(result.status(), 200, path);
            await page.waitForFunction(() => window.__lanmaoShellApi);
        };
        const go = async path => {
            await page.evaluate(path => window.__lanmaoShellNavigate(path), path);
            await page.waitForFunction(() => {
                const api = window.__lanmaoShellApi;
                return api && (api.activeKey === api.hostKey || api.panes.get(api.activeKey)?.ready);
            });
        };
        try {
            let timer;
            try {
                await Promise.race([run(page, open, go), new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error('浏览器场景超时 ' + name)), 45000);
                })]);
            } finally { clearTimeout(timer); }
            assert.deepEqual(errors, []);
            console.log('PASS', name, width);
        } catch (error) {
            console.error('FAIL', name, errors.slice(0, 3));
            throw error;
        } finally { await context.close(); }
    }

    async function prepareSlowBook(page, open, mode = 'scroll') {
        await open('/study/');
        await page.evaluate(async mode => {
            const {createReaderBookDb} = await import('/lib/reader-book-db.mjs');
            const suffix = ':account:00000000-0000-4000-8000-000000000001';
            const db = createReaderBookDb({dbName: 'lanmao_reader_db_v1' + suffix});
            const paragraphs = Array.from({length: 100}, (_, i) => '用于验证本机章节加载和跳转的位置。' + i);
            const chapters = [0, 1, 2, 3].map(i => ({
                title: '测试章节' + i, content: [...paragraphs, '专属目标' + i, ...paragraphs],
            }));
            if (!await db.saveBook({id: 'slow', title: '慢速加载测试', author: '测试', chapters})) throw Error('写入测试书失败');
            const save = (key, value) => localStorage.setItem('lanmao_reader_' + key + suffix, JSON.stringify(value));
            save('settings_v1', {animMode: mode});
            save('highlights_v1', {slow: [{id: 'anchor', bookId: 'slow', chapterIndex: 2, exact: '目标2', prefix: '', suffix: ''}]});
            save('book_progress_v2', {slow: {chapterIndex: 0, page: 2, scrollRatio: 0.25, scrollAnchorVersion: 2}});
        }, mode);
        await page.addInitScript(() => {
            const get = IDBObjectStore.prototype.get;
            IDBObjectStore.prototype.get = function (key) {
                const original = get.call(this, key);
                if (this.name !== 'book_chapters' || key !== 'slow::2' || window.fixture.started) return original;
                window.fixture.started = true;
                const delayed = {};
                original.onsuccess = () => {
                    delayed.result = original.result;
                    window.fixture.release = (missing = false) => {
                        if (missing) delayed.result = null;
                        delayed.onsuccess();
                    };
                };
                original.onerror = () => delayed.onerror();
                return delayed;
            };
            window.fixture.progress = () => JSON.parse(localStorage.getItem('lanmao_reader_book_progress_v2:account:00000000-0000-4000-8000-000000000001')).slow;
        });
    }

    const settleLayout = page => page.evaluate(() => new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }));

    await scenario('delayed deep link, retry and highlight reveal', 390, async (page, open) => {
        await page.emulateMedia({reducedMotion: 'reduce'});
        await prepareSlowBook(page, open);
        await open('/reader.html?book=slow&chapter=2&highlight=anchor');
        await page.waitForFunction(() => window.fixture.release);
        await settleLayout(page);
        assert.equal(await page.evaluate(() => document.body.textContent.includes('原文已无法定位')), false);
        await page.evaluate(() => window.fixture.release(true));
        await page.locator('.reader-load-error button').waitFor();
        assert.equal(await page.evaluate(() => window.fixture.progress().chapterIndex), 0);
        await page.locator('.reader-load-error button').click();
        await page.waitForFunction(() => {
            const mark = document.querySelector('#reader-content .reader-highlight--flash');
            const vp = document.querySelector('#reader-viewport').getBoundingClientRect();
            return mark && mark.getBoundingClientRect().top > vp.top && mark.getBoundingClientRect().bottom < vp.bottom;
        });
        assert.equal(await page.evaluate(() => window.fixture.progress().chapterIndex), 2);
    });

    await scenario('preserve scroll across reload and delayed chapter switches', 360, async (page, open) => {
        await prepareSlowBook(page, open);
        await open('/reader.html?book=slow');
        const top = () => page.locator('#reader-viewport').evaluate(el => el.scrollTop);
        await page.waitForFunction(() => document.querySelector('#reader-viewport').scrollTop > 500);
        const original = await top();
        await open('/reader.html?book=slow');
        await page.waitForFunction(() => document.querySelector('#reader-viewport').scrollTop > 500);
        assert.ok(Math.abs(original - await top()) <= 1, '刷新不应逐次向章首偏移');
        await page.evaluate(() => document.querySelectorAll('#reader-toc-list button')[2].click());
        await page.waitForFunction(() => window.fixture.release);
        await settleLayout(page);
        assert.equal(await page.evaluate(() => window.fixture.progress().chapterIndex), 0);
        await page.evaluate(() => window.fixture.release());
        await page.waitForFunction(() => window.fixture.progress()?.chapterIndex === 2);
        assert.equal(await top(), 0);
        await page.keyboard.press('ArrowLeft');
        await page.waitForFunction(() => window.fixture.progress().chapterIndex === 1);
        assert.ok(await top() > 500, '上一页应回到上一章尾部');
        await page.waitForFunction(() => document.querySelector('#scroll-chapter-2 mark.reader-highlight'));
    });

    await scenario('late chapter cannot replace a newer book', 390, async (page, open) => {
        await prepareSlowBook(page, open, 'slide');
        await open('/reader.html?book=slow&chapter=2&highlight=anchor');
        await page.waitForFunction(() => window.fixture.release);
        await page.evaluate(() => window.__lanmaoOpenReaderTarget('?book=flow&chapter=1'));
        await page.waitForFunction(() => document.querySelector('#reader-header-title').textContent.includes('专注学习入门笔记'));
        await page.evaluate(() => window.fixture.release());
        await settleLayout(page);
        assert.equal(await page.locator('.reader-highlight--flash').count(), 0);
        assert.equal(await page.evaluate(() => window.fixture.progress().chapterIndex), 0);
        assert.equal(await page.evaluate(() => document.querySelector('#reader-content').textContent.includes('专属目标2')), false);
    });

    await scenario('search through highlighted text, return and clear', 390, async (page, open) => {
        await page.emulateMedia({reducedMotion: 'reduce'});
        await prepareSlowBook(page, open);
        await open('/reader.html?book=slow');
        await page.waitForFunction(() => document.querySelector('#reader-viewport').scrollTop > 500);
        const original = await page.locator('#reader-viewport').evaluate(el => el.scrollTop);
        const type = value => page.evaluate(val => {
            const input = document.querySelector('#reader-inbook-search-input');
            input.value = val;
            input.dispatchEvent(new Event('input'));
        }, value);
        await type('专属目标2');
        await page.waitForFunction(() => document.querySelector('.search-result-card'));
        await page.evaluate(() => document.querySelector('.search-result-card').click());
        await page.waitForFunction(() => document.querySelector('mark.reader-search-hit.active'));
        const active = page.locator('mark.reader-search-hit.active');
        assert.equal((await active.allTextContents()).join(''), '专属目标2');
        await page.evaluate(() => document.querySelector('#btn-search-return').click());
        await page.waitForFunction(() => window.fixture.progress()?.chapterIndex === 0);
        await settleLayout(page);
        assert.equal(await page.locator('#reader-viewport').evaluate(el => el.scrollTop), original);
        await type('目标');
        await page.evaluate(() => document.querySelector('#reader-inbook-search-clear').click());
        // 等过输入防抖期，确保旧结果不会再次回到已清空的面板。
        await page.waitForTimeout(300);
        assert.equal(await page.locator('.search-result-card').count(), 0);
        assert.match(await page.locator('#reader-inbook-search-meta').textContent(), /输入关键词/);
    });

    await scenario('one shared clock and one session on home', 390, async (page, open, go) => {
        await open('/');
        await page.waitForFunction(() => window.__lanmaoFocusHost);
        await page.waitForFunction(() => window.__lanmaoShellApi.prefetchedUrls.size >= 4);
        assert.equal(await page.evaluate(() => frames.length), 0);
        assert.equal(await page.evaluate(() => window.fixture.sessions), 1);
        await page.locator('#focus-main-start').click();
        await page.waitForFunction(() => window.__lanmaoFocusHost.getSnapshot().state.isRunning);
        const end = await page.evaluate(() => window.__lanmaoFocusHost.getSnapshot().state.endTime);
        for (let n = 0; n < 2; n++) {
            await go('/reader.html');
            await go('/study/');
            await go('/');
        }
        assert.equal(await page.evaluate(() => window.__lanmaoFocusHost.getSnapshot().state.endTime), end);
        assert.equal(await page.evaluate(() => window.__lanmaoFocusHost.getActiveTimerCount()), 1);
        assert.equal(await page.evaluate(() => window.fixture.clients), 1);
        assert.equal(await page.evaluate(() => frames.length), 2);
        await page.locator('#focus-main-start').click();
        await page.waitForFunction(() => window.__lanmaoFocusHost.getActiveTimerCount() === 0);
    });

    await scenario('non-clock entry point', 360, async (page, open, go) => {
        await open('/profile.html');
        await go('/study/');
        await page.waitForFunction(() => window.__lanmaoFocusHost);
        const frame = page.frameLocator('iframe[data-shell-pane="study"]');
        await frame.locator('#focus-main-start').click();
        await page.waitForFunction(() => window.__lanmaoFocusHost.getActiveTimerCount() === 1);
        await go('/reader.html');
        await go('/');
        for (const child of page.frames().filter(f => f.parentFrame())) {
            assert.equal(await child.evaluate(() => window.fixture.timerStarts), 0);
        }
        assert.equal(await page.evaluate(() => window.__lanmaoFocusHost.getActiveTimerCount()), 1);
        await go('/study/');
        await frame.locator('#focus-main-start').click();
        await page.waitForFunction(() => window.__lanmaoFocusHost.getActiveTimerCount() === 0);
    });

    await scenario('reader as host, deep link and back', 390, async (page, open, go) => {
        await open('/reader.html');
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready'));
        await go('/study/');
        const count = await page.evaluate(() => history.length);
        await go('/reader.html?book=flow&chapter=1');
        await page.waitForFunction(() => document.querySelector('#reader-header-title').textContent.includes('专注学习入门笔记'));
        assert.equal(await page.evaluate(() => history.length), count + 1);
        await page.goBack();
        await page.waitForFunction(() => window.__lanmaoShellApi.activeKey === 'study');
        await page.goForward();
        await page.waitForFunction(() => window.__lanmaoShellApi.activeKey === 'reader');
        assert.equal(await page.evaluate(() => new URL(location.href).searchParams.get('book')), 'flow');
    });

    await scenario('large TXT, IndexedDB backup and retry button', 390, async (page, open) => {
        await open('/reader.html');
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready') && window.fixture.stores.includes('books_meta'));
        const data = '第一章 开始\n模拟正文\n' + '重复测试段落。\n'.repeat(2500) + '第二章 结束\n结尾完整标记';
        await page.setInputFiles('#shelf-file-input', {name: '离线测试.txt', mimeType: 'text/plain', buffer: Buffer.from(data)});
        await page.waitForFunction(() => document.querySelector('#reader-content')?.textContent.includes('模拟正文'));
        const id = await page.evaluate(() => new URL(location.href).searchParams.get('book'));
        assert.ok(id);
        const exported = await page.evaluate(async bookId => {
            const {createReaderBookDb} = await import('/lib/reader-book-db.mjs');
            const db = createReaderBookDb({dbName: 'lanmao_reader_db_v1:account:00000000-0000-4000-8000-000000000001'});
            const book = (await db.exportAllBooks()).find(row => row.id === bookId);
            return {chapters: book?.chapters.length, complete: JSON.stringify(book || {}).includes('结尾完整标记'),
                duplicated: Object.keys(localStorage).some(k => k.includes('custom_books_v1'))};
        }, id);
        assert.deepEqual(exported, {chapters: 2, complete: true, duplicated: false});
        await page.addInitScript(() => {
            const get = IDBObjectStore.prototype.get;
            let once = true;
            IDBObjectStore.prototype.get = function(key) {
                if (once && this.name === 'book_chapters') { once = false; return get.call(this, 'temporary-error'); }
                return get.call(this, key);
            };
        });
        await open('/reader.html?book=' + encodeURIComponent(id));
        await page.locator('.reader-load-error button').click();
        await page.waitForFunction(() => document.querySelector('#reader-content').textContent.includes('模拟正文'));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    });

    await scenario('transaction rollback, migration, incomplete backup', 390, async (page, open) => {
        await open('/reader.html');
        const actual = await page.evaluate(async () => {
            const {createReaderBookDb, LEGACY_BOOK_STORE, CHAPTER_STORE} = await import('/lib/reader-book-db.mjs');
            const result = req => new Promise((resolve, reject) => {
                req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
            });
            const done = tx => new Promise((resolve, reject) => {
                tx.oncomplete = resolve; tx.onabort = tx.onerror = () => reject(tx.error);
            });
            const dbName = 'qa-legacy';
            const req = indexedDB.open(dbName, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(LEGACY_BOOK_STORE, {keyPath: 'id'});
            const old = await result(req);
            const tx = old.transaction(LEGACY_BOOK_STORE, 'readwrite');
            const book = {id: 'text', title: '旧书', chapters: [{title: '开始', content: '完整正文'}, {title: '结束', content: ['最后一段']}]};
            tx.objectStore(LEGACY_BOOK_STORE).put(book);
            tx.objectStore(LEGACY_BOOK_STORE).put({id: 'pdf', format: 'pdf', title: '示例', pdfData: Uint8Array.of(1, 2, 3).buffer, chapters: []});
            await done(tx);
            const db = createReaderBookDb({dbName});
            let blocked = false;
            try { await db.listBookMeta(); } catch { blocked = true; }
            old.close();
            (await result(indexedDB.open(dbName, 2))).close();
            const conn = await db.open();
            const count = await result(conn.transaction(LEGACY_BOOK_STORE).objectStore(LEGACY_BOOK_STORE).count());
            const rolledBack = !await db.saveBook({...book, title: '不应保存', chapters: [{title: '无法克隆', content: [() => {}]}]});
            const exported = await db.exportAllBooks();
            const text = exported.find(b => b.id === 'text');
            const pdf = exported.find(b => b.id === 'pdf');
            const missing = conn.transaction(CHAPTER_STORE, 'readwrite');
            missing.objectStore(CHAPTER_STORE).delete('text::1');
            await done(missing);
            let stopped = false;
            try { await db.exportAllBooks(); } catch { stopped = true; }
            return {blocked, count, rolledBack, title: text.title, body: text.chapters[0].content, size: pdf.pdfData.byteLength, stopped};
        });
        assert.deepEqual(actual, {blocked: true, count: 0, rolledBack: true, title: '旧书', body: '完整正文', size: 3, stopped: true});
    });

    await scenario('blocked audio cache, eviction and connection release', 390, async (page, open) => {
        await open('/study/');
        const result = await page.evaluate(async () => {
            const {createAudioBlobCache} = await import('/lib/ambient-blob-cache.mjs');
            const name = 'lanmao_ambient_cloud_cache_v1';
            const openDb = version => new Promise((resolve, reject) => {
                const req = indexedDB.open(name, version);
                req.onerror = () => reject(req.error);
                req.onsuccess = () => resolve(req.result);
                req.onblocked = () => reject(new Error('音频缓存连接没有及时释放'));
            });
            const legacy = await openDb(1);
            const options = {now: () => 123, maxEntries: 2};
            const cache = createAudioBlobCache(options);
            const peer = createAudioBlobCache(options);
            const fallback = (await cache.get('t1', 'u/1')) === null;
            legacy.close();
            await cache.put('t1', 'u/1', new ArrayBuffer(3));
            await peer.put('t2', 'u/2', new ArrayBuffer(4));
            const hit = (await cache.get('t1', 'u/1'))?.byteLength;
            await peer.put('t3', 'u/3', new ArrayBuffer(5));
            const gone = (await cache.get('t2', 'u/2')) === null;
            const remained = (await peer.get('t1', 'u/1'))?.byteLength;
            const upgraded = await openDb(3);
            upgraded.close();
            return {fallback, hit, gone, remained, scannedAudio: window.fixture.stores.includes('tracks')};
        });
        assert.deepEqual(result, {fallback: true, hit: 3, gone: true, remained: 3, scannedAudio: false});
    });

    await scenario('member route changes profile', 1280, async (page, open) => {
        await open('/space.html');
        await page.getByText('本人测试空间', {exact: true}).first().waitFor();
        await page.evaluate(() => window.__lanmaoShellNavigate('/space.html?user=00000000-0000-4000-8000-000000000002'));
        await page.getByText('另一位测试成员', {exact: true}).first().waitFor();
        assert.equal(await page.locator('#space-editor').isVisible(), false);
    });
} finally {
    try { await browser?.close(); } finally { server.kill(); }
}
