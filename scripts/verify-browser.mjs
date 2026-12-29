// 本地与 CI 在构建产物上验收。只用合成账号，拦截所有非回环请求，不读取生产站数据。
// 运行前准备干净的 dist、Playwright 和 Chrome，设置方式见 README。
import {strict as assert} from 'node:assert';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {findChrome} from './test-environment.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(root, process.argv[2] || 'dist');
if (!existsSync(resolve(dist, 'reader.html'))) throw new Error('需要先构建网站发布目录。');
const moduleUrl = process.env.PLAYWRIGHT_MODULE ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href : 'playwright';
const {chromium} = await import(moduleUrl);
const executablePath = findChrome({playwright: true});
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const server = spawn(python, ['-u', '-m', 'http.server', '0', '--bind', '127.0.0.1', '--directory', dist], {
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
            async getSession() {
                window.fixture.sessions++;
                return {data: {session: sessionStorage.getItem('fixture-guest') ? null : {user}}};
            },
            async signInWithPassword() {
                sessionStorage.removeItem('fixture-guest');
                return {data: {session: {user}}};
            },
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
    browser = await chromium.launch({
        headless: true, executablePath,
        args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
    console.log('[browser]', browser.version(), executablePath ? 'Chrome/Chromium' : 'Playwright Chromium');
    for (const [path, marker] of Object.entries({
        '/': 'blue-hour.svg', '/desk.html': 'home-primary-action', '/login.html': 'login-form', '/study/': 'study-main',
        '/reader.html': 'reader-audio-panel', '/space.html': 'space-form', '/memo.html': 'memo-sync-status',
        '/lib/ambient-blob-cache.mjs': 'createAudioBlobCache', '/lib/ambient-cloud.mjs': 'STALE_AUDIO_SESSION',
        '/lib/app-shell.mjs': 'getNavigationSummary', '/reader.js': 'showReadRetry',
        '/lib/core/navigation-assets.mjs': 'prefetchAllowed', '/lib/core/navigation-timing.mjs': 'createNavigationTiming',
        '/lib/supabase-client.js': 'canRetryRead', '/focus.js': '__lanmaoEnsureFocusHost',
        '/tools/': 'tools-search', '/404.html': '页面未找到', '/offline.html': '暂时无法连接',
        '/lib/ui/home-start.css': 'body.home-simple #home',
        '/lib/ui/shelf-start.css': 'body.reader-body #view-bookshelf',
        '/lib/ui/study-focus.css': 'body.study-page #focus',
        '/lib/ui/login-start.css': 'body.login-page #login-intro',
        '/lib/ui/account-start.css': 'body.account-page',
        '/lib/ui/profile-start.css': 'body.profile-page',
        '/lib/ui/space-start.css': 'body.space-page',
        '/lib/ui/memo-start.css': 'body.memo-page',
        '/lib/ui/tools-start.css': 'body.tools-page',
        '/lib/ui/fallback-start.css': 'body.fallback-page',
    })) {
        const res = await fetch(origin + path);
        assert.equal(res.status, 200, path);
        assert.ok((await res.text()).includes(marker), path);
    }
    console.log('PASS http.server status + markers');
    const required = {
        home: 'small Android home, legacy browser APIs and timer dismissal',
        timer: 'active timer keeps a reading shortcut and player clears the controls',
        reader: 'tap a book on the mobile shelf and read its first chapter',
        retry: 'failed navigation retries latest book without caching an error page',
    };
    const passed = new Set();
    async function scenario(name, width, run) {
        assert.ok(!passed.has(name), '重复浏览器场景 ' + name);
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
            assert.equal(new URL(page.url()).origin, origin, '场景必须打开本次构建的网站');
        } catch (error) {
            console.error('FAIL', name, errors.slice(0, 3));
            throw error;
        } finally { await context.close(); }
        passed.add(name);
        console.log('PASS', name, width);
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

    await scenario('public homepage and journal work without a session', 360, async page => {
        const privateRequests = [];
        page.on('request', request => {
            const path = new URL(request.url()).pathname;
            if (/auth-guard|memo-config|supabase|guestbook|app-shell|sbproxy/.test(path)) privateRequests.push(path);
        });
        await page.goto(origin + '/');
        await page.locator('#menu').tap();
        await page.locator('#navigation a[href="#projects"]').tap();
        assert.equal(await page.locator('#menu').getAttribute('aria-expanded'), 'false');
        await page.locator('#find').tap();
        await page.locator('#lookup input').fill('二分查找');
        await page.locator('#results a[href="/journal/one-example/"]').tap();
        await page.locator('.post h1').waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        await page.locator('.back').tap();
        await page.locator('#writing').waitFor();
        assert.equal(await page.locator('#study a').getAttribute('href'), '/desk.html');
        assert.deepEqual(privateRequests, []);
    });

    await scenario('guest returns from login to the public site or the requested guestbook', 320, async page => {
        await page.emulateMedia({reducedMotion: 'reduce'});
        await page.goto(origin + '/');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        await page.evaluate(() => sessionStorage.setItem('fixture-guest', '1'));
        await page.locator('#study a').tap();
        await page.waitForURL(url => url.pathname === '/login.html');
        assert.equal(new URL(page.url()).searchParams.get('next'), '/desk.html');
        await page.locator('#login-panel a[href="/"]').tap();
        await page.waitForURL(origin + '/');
        await page.locator('a[href="/desk.html#contact"]').tap();
        await page.waitForURL(url => url.pathname === '/login.html');
        assert.equal(new URL(page.url()).searchParams.get('next'), '/desk.html#contact');
        await page.locator('#login-email').fill('visitor@example.invalid');
        await page.locator('#login-password').fill('FixtureOnly123');
        await page.locator('#login-button').tap();
        await page.waitForURL(origin + '/desk.html#contact');
        await page.waitForFunction(() => window.__lanmaoAuthedUserId && window.__lanmaoShellApi);
        await page.waitForFunction(() => {
            const rect = document.querySelector('#contact').getBoundingClientRect();
            return rect.top >= 0 && rect.top < innerHeight && rect.bottom > 0;
        });
        await page.locator('.nav-logo').tap();
        await page.waitForURL(origin + '/');
    });

    await scenario('public navigation, search and article theme at tablet width', 768, async page => {
        await page.emulateMedia({colorScheme: 'light', reducedMotion: 'reduce'});
        await page.goto(origin + '/');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        await page.locator('#theme').click();
        for (const hash of ['#study', '#about']) {
            await page.locator('#navigation a[href="' + hash + '"]').click();
            await page.locator('#navigation a[aria-current="location"][href="' + hash + '"]').waitFor();
        }
        await page.locator('#find').click();
        await page.locator('#lookup input').fill('无匹配的测试文本');
        assert.match(await page.locator('#results').innerText(), /没有找到/);
        // 原生 search 输入框可能先用 Escape 清空查询。空查询时应能退出对话框。
        await page.locator('#lookup input').clear();
        assert.ok(await page.locator('#results a').count() > 0);
        await page.keyboard.press('Escape');
        await page.locator('#lookup').waitFor({state: 'hidden'});
        await page.locator('.entries a').first().click();
        await page.locator('.post h1').waitFor();
        assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    });

    await scenario(required.home, 360, async (page, open) => {
        await page.emulateMedia({reducedMotion: 'reduce'});
        await page.setViewportSize({width: 360, height: 665});
        await page.addInitScript(() => {
            delete Object.hasOwn;
            delete Crypto.prototype.randomUUID;
        });
        await open('/desk.html');
        const timer = page.locator('#pomodoro-toggle');
        const panel = page.locator('#pomodoro-panel');
        await timer.waitFor();
        await settleLayout(page);
        assert.deepEqual(await page.evaluate(() => [typeof Object.hasOwn, typeof crypto.randomUUID]), ['function','function']);
        const navbar = page.locator('.home-nav-tools button:visible');
        assert.ok(await navbar.count() >= 3);
        assert.deepEqual(await navbar.evaluateAll(buttons => buttons.filter(el => {
            const b = el.getBoundingClientRect();
            return b.left < 0 || b.right > window.innerWidth || b.width < 43.9 || b.height < 43.9;
        }).map(el => el.id)), []);
        await timer.tap();
        await panel.waitFor();
        const checkPanel = () => panel.evaluate(el => {
            const b = el.getBoundingClientRect();
            return b.left >= 0 && b.right <= innerWidth && b.top >= 0 &&
                b.bottom <= document.querySelector('.mobile-dock').getBoundingClientRect().top;
        });
        assert.ok(await checkPanel());
        await page.locator('#pomodoro-start').focus();
        await page.keyboard.press('Escape');
        await panel.waitFor({state:'hidden'});
        assert.equal(await timer.evaluate(el => el === document.activeElement), true);
        await page.locator('#theme-toggle').tap();
        assert.equal(await page.evaluate(() => document.body.dataset.theme), 'dark');
        await timer.tap();
        await panel.waitFor();
        const darkStyle = await panel.evaluate(el => {
            const s = getComputedStyle(el);
            return {
                backgroundColor: s.backgroundColor,
                backdropFilter: s.backdropFilter,
            };
        });
        assert.equal(darkStyle.backgroundColor, 'rgb(28, 28, 31)');
        assert.equal(darkStyle.backdropFilter, 'none');
        await page.locator('#theme-toggle').tap();
        await panel.waitFor({state:'hidden'});
        assert.equal(await page.evaluate(() => document.body.dataset.theme), 'light');
        await timer.tap();
        await panel.waitFor();
        await page.locator('#spotlight-trigger').tap();
        await panel.waitFor({state:'hidden'});
        await page.locator('#spotlight-input').waitFor();
        await page.setViewportSize({width:360, height:409});
        await settleLayout(page);
        assert.ok(await page.locator('#spotlight-dialog').evaluate(el => {
            const b = el.getBoundingClientRect();
            return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight + 1;
        }));
    });

    await scenario('short Android viewport shows five study controls above bottom navigation', 360, async (page, open) => {
        await page.emulateMedia({reducedMotion: 'reduce'});
        await page.setViewportSize({width:360, height:665});
        await open('/study/');
        await page.locator('#focus-main-start').waitFor();
        await settleLayout(page);
        for (const width of [360, 375, 390, 412]) {
            await page.setViewportSize({width, height:665});
            await settleLayout(page);
            const result = await page.evaluate(() => {
                const limit = document.querySelector('.mobile-dock').getBoundingClientRect().top;
                const controls = [...document.querySelectorAll('#focus .focus-controls button')];
                const row = controls.map(el => el.getBoundingClientRect());
                return [row.length, new Set(row.map(b => Math.round(b.y))).size, row.every(b =>
                    b.width >= 43.9 && b.height >= 43.9 && b.left >= 0 && b.right <= innerWidth &&
                    b.bottom <= limit && b.top >= 0 && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('button'))];
            });
            assert.deepEqual(result, [5,1,true], 'study controls at ' + width);
        }
        await page.locator('[data-mode="short-break"].focus-mode-btn').tap();
        await page.waitForFunction(() => document.querySelector('#focus-main-timer').textContent === '05:00');
    });

    await scenario('shelf status before one percent and tap through to native file picker', 360, async (page, open) => {
        await page.setViewportSize({width:360, height:665});
        await open('/reader.html');
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready') && window.fixture.stores.includes('books_meta'));
        assert.equal(await page.locator('#shelf-hero-status').innerText(), '推荐试读');
        assert.equal(await page.locator('#shelf-hero-bar').evaluate(el => el.style.width), '0%');
        await page.evaluate(() => {
            const key = 'lanmao_reader_progress_v1:account:00000000-0000-4000-8000-000000000001';
            localStorage.setItem(key, JSON.stringify({bookId:'prince',chapterIndex:0,page:1,totalPages:1,mode:'scroll',scrollRatio:0.001}));
        });
        await open('/reader.html');
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready') && window.fixture.stores.includes('books_meta'));
        assert.equal(await page.locator('#shelf-hero-status').innerText(), '最近在读');
        assert.equal(await page.locator('#shelf-hero-pct').innerText(), '已开始阅读');
        assert.equal(await page.locator('[data-book="prince"] .card-progress-pill').innerText(), '已开始阅读');
        const quick = page.locator('#shelf-quick-file');
        assert.equal(await quick.getAttribute('accept'), await page.locator('#shelf-file-input').getAttribute('accept'));
        const box = await page.locator('.shelf-quick-import').boundingBox();
        assert.ok(box && box.height >= 44 && box.y >= 0 && box.y + box.height <= 665);
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
            page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)]);
        assert.equal(await chooser.element().getAttribute('id'), 'shelf-quick-file');
        await chooser.setFiles({name:'书架点选测试.txt',mimeType:'text/plain',buffer:Buffer.from('第一章 开始\n本地文件选择完成。')});
        await page.waitForFunction(() => document.querySelector('#reader-content')?.textContent.includes('本地文件选择完成'));
        assert.equal(await quick.inputValue(), '');
        assert.equal(await page.locator('#shelf-file-input').inputValue(), '');
    });

    await scenario(required.reader, 360, async (page, open) => {
        await page.setViewportSize({width: 360, height: 665});
        await open('/reader.html');
        await page.locator('body[data-reader-ready]').waitFor();
        await page.locator('.book-card-item[data-book="flow"]').tap();
        await page.locator('#view-reader').waitFor();
        await page.locator('#reader-content p').filter({hasText: '深度工作的能力'}).first().waitFor();
        assert.match(await page.locator('#reader-header-title').textContent(), /专注学习入门笔记/);
        assert.match(await page.locator('#reader-header-chapter').textContent(), /第一讲/);
    });

    await scenario('reader search, form controls and dialogs use the paper theme', 360, async (page, open) => {
        await page.emulateMedia({colorScheme:'dark', reducedMotion:'reduce'});
        await open('/reader.html');
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready'));
        for (const paper of ['parchment','green','white','dark']) {
            await page.emulateMedia({colorScheme:paper === 'dark' ? 'light' : 'dark'});
            await page.evaluate(name => document.documentElement.dataset.readerTheme = name, paper);
            await settleLayout(page);
            const result = await page.evaluate(() => {
                const style = selector => getComputedStyle(document.querySelector(selector));
                const shelf = style('#view-bookshelf');
                const fields = [...document.querySelectorAll('input[type="search"]')];
                const dialogs = ['#reader-copy-dialog','#storage-guard-dialog','#reader-audio-panel'];
                return [
                    style('#shelf-sort-select').colorScheme,
                    fields.length,
                    fields.every(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)' &&
                        getComputedStyle(el).color === shelf.color &&
                        getComputedStyle(el, '::placeholder').color === getComputedStyle(document.querySelector('#shelf-search-input'), '::placeholder').color),
                    dialogs.every(id => style(id).backgroundColor === shelf.backgroundColor),
                    style('#online-custom-title-input').color === shelf.color,
                    style('#reader-copy-dialog textarea').color === style('#reader-copy-dialog').color,
                ];
            });
            assert.deepEqual(result, [paper === 'dark' ? 'dark' : 'light', 3, true, true, true, true], paper);
        }
    });

    await scenario('sample and review editor follow the paper and save a card', 360, async (page, open) => {
        await page.emulateMedia({colorScheme: 'dark', reducedMotion: 'reduce'});
        await page.setViewportSize({width: 360, height: 665});
        await open('/reader.html?book=prince&chapter=0&sample=1');
        const dialog = page.locator('dialog.review-editor[open]');
        await dialog.waitFor();
        assert.equal(await page.locator('html').getAttribute('data-reader-theme'), 'parchment');
        const checkPanel = async () => {
            const result = await dialog.evaluate(panel => {
                const {top, bottom} = panel.getBoundingClientRect();
                const style = getComputedStyle(panel);
                const targets = [...panel.querySelectorAll('button, input, textarea, select')];
                return {
                    paper: style.getPropertyValue('--lm-surface').trim(),
                    background: style.backgroundColor,
                    fits: top >= 0 && bottom <= innerHeight && panel.scrollWidth <= panel.clientWidth,
                    touch: targets.length > 0 && targets.every(el => el.offsetWidth >= 44 && el.offsetHeight >= 44),
                };
            });
            assert.deepEqual(result, {paper: '#fffaf0', background: 'rgb(255, 250, 240)', fits: true, touch: true});
        };
        await checkPanel();
        await dialog.getByRole('button', {name: '划下这段，出一道题'}).tap();
        const field = dialog.locator('textarea');
        await field.waitFor();
        await checkPanel();
        assert.ok(await field.evaluate(el => el === document.activeElement));
        const question = '为什么要把书送给这个人？';
        await field.fill(question);
        await dialog.locator('button[type=submit]').tap();
        await dialog.waitFor({state: 'hidden'});
        await open('/study/');
        await page.locator('#card-manager > summary').tap();
        const saved = page.locator('#card-edit textarea');
        await saved.waitFor();
        assert.equal(await saved.inputValue(), question);
    });

    await scenario('missing progress module reports a visible reader startup error', 390, async (page, open) => {
        await page.route('**/lib/reader-progress.mjs*', route => route.fulfill({status: 404, body: ''}));
        await open('/reader.html');
        await page.locator('#reader-session-status').filter({hasText: '暂时无法打开书架'}).waitFor();
        assert.equal(await page.locator('body[data-reader-ready]').count(), 0);
    });

    await scenario('active dock preserves page, study links use one history entry', 360, async (page, open, go) => {
        await page.emulateMedia({reducedMotion:'reduce'});
        await open('/desk.html');
        const dock = page.locator('.mobile-dock');
        await dock.waitFor();
        const first = await page.evaluateHandle(() => window.__lanmaoShellApi);
        await dock.locator('a[href="/desk.html"]').tap();
        await settleLayout(page);
        assert.ok(await page.evaluate(previous => previous === window.__lanmaoShellApi, first));
        await go('/study/');
        const study = page.frameLocator('iframe[data-shell-pane="study"]');
        await study.locator('#card-manager').waitFor();
        const before = await page.evaluate(() => history.length);
        await page.evaluate(() => {
            window.fixture.hostToggles = 0;
            window.addEventListener('lanmao-pane-visibility', () => window.fixture.hostToggles++);
        });
        await study.locator('.study-top a[href="#study-plan"]').tap();
        await page.waitForFunction(() => location.hash === '#study-plan');
        await settleLayout(page);
        assert.equal(await page.evaluate(() => history.length), before + 1);
        assert.equal(await study.locator('body').evaluate(() => location.hash), '#study-plan');
        await study.locator('#study-goal').fill('当前页保留这条本机草稿');
        await page.goBack();
        await page.waitForFunction(() => location.pathname === '/study/' && !location.hash);
        assert.equal(await study.locator('body').evaluate(() => location.hash), '');
        await page.waitForFunction(() => document.querySelector('iframe[data-shell-pane="study"]').contentWindow.scrollY < 2);
        assert.equal(await page.evaluate(() => window.fixture.hostToggles), 0);
        await page.goBack();
        await page.waitForFunction(() => window.__lanmaoShellApi.activeKey === 'home');
        await page.goForward();
        await page.waitForFunction(() => window.__lanmaoShellApi.activeKey === 'study');
        await dock.locator('a[href="/study/"]').tap();
        assert.equal(await study.locator('#study-goal').inputValue(), '当前页保留这条本机草稿');
        assert.ok(await page.evaluate(previous => previous === window.__lanmaoShellApi, first));
        await first.dispose();
    });

    await scenario(required.retry, 360, async (page,open) => {
        await page.emulateMedia({reducedMotion:'reduce'});
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await open('/desk.html');
        await page.route('**/reader.html?*', async route => {
            await gate;
            await route.abort('failed');
        }, {times:1});
        const notice = page.locator('.shell-notice');
        await page.evaluate(() => window.__lanmaoShellNavigate('/reader.html?book=solitude'));
        await notice.waitFor();
        assert.match(await notice.innerText(), /正在打开阅读器/);
        await page.evaluate(() => window.__lanmaoShellNavigate('/reader.html?book=flow&chapter=1'));
        const count = await page.evaluate(() => history.length);
        release();
        await notice.locator('button').first().waitFor();
        assert.match(await notice.innerText(), /暂时无法打开/);
        assert.equal(await page.evaluate(() => window.__lanmaoShellApi.panes.get('reader').ready), false);
        assert.equal(await page.evaluate(() => window.__lanmaoShellApi.getNavigationSummary()['reader.load']), undefined);
        await notice.getByRole('button',{name:'重新加载'}).tap();
        const reader = page.frameLocator('iframe[data-shell-pane="reader"]');
        await reader.locator('#view-reader').waitFor();
        await notice.waitFor({state:'hidden'});
        await page.waitForFunction(() => window.__lanmaoShellApi.panes.get('reader')?.ready);
        assert.equal(await page.evaluate(() => history.length), count);
        assert.equal(await page.locator('iframe[data-shell-pane="reader"]').count(), 1);
        assert.equal(await reader.locator('body').evaluate(() => new URL(location.href).searchParams.get('book')), 'flow');
        assert.equal(await reader.locator('body').evaluate(() => new URL(location.href).searchParams.get('chapter')), '1');
        await reader.locator('#reader-content p').filter({hasText: '为什么微信读书'}).first().waitFor();
        assert.match(await reader.locator('#reader-header-title').textContent(), /专注学习入门笔记/);
        assert.match(await reader.locator('#reader-header-chapter').textContent(), /第二讲/);
    });

    await scenario('offline HTML and stale navigation do not cover the active tab', 360, async (page, open, go) => {
        await open('/desk.html');
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route('**/study/?shell=1', async route => {
            await gate;
            await route.fulfill({status:200,contentType:'text/html',body:'<html><body>暂时离线</body></html>'});
        }, {times:1});
        await page.locator('.mobile-dock a[href="/study/"]').tap();
        const notice = page.locator('.shell-notice');
        await notice.waitFor();
        await go('/reader.html');
        release();
        await page.waitForFunction(() => window.__lanmaoShellApi.panes.get('study')?.failed);
        assert.equal(await notice.isVisible(), false);
        assert.equal(await page.evaluate(() => window.__lanmaoShellApi.activeKey), 'reader');
        await go('/study/');
        const study = page.frameLocator('iframe[data-shell-pane="study"]');
        await study.locator('#focus-main-start').waitFor();
        assert.equal(await page.locator('iframe[data-shell-pane="study"]').count(), 1);
        assert.equal(await notice.isVisible(), false);
    });

    await scenario(required.timer, 360, async (page,open,go) => {
        await page.emulateMedia({reducedMotion:'no-preference'});
        await page.setViewportSize({width:360,height:665});
        await page.addInitScript(() => {
            const progress = 'lanmao_reader_progress_v1:account:00000000-0000-4000-8000-000000000001';
            localStorage.setItem(progress, JSON.stringify({bookId:'flow',page:2,hasRead:true}));
        });
        await open('/desk.html');
        await page.waitForFunction(() => window.__lanmaoFocusHost && window.__lanmaoAmbientHost);
        await page.locator('#pomodoro-toggle').tap();
        await page.locator('#pomodoro-start').tap();
        await page.waitForFunction(() => window.__lanmaoFocusHost.getSnapshot().state.isRunning);
        const end = await page.evaluate(() => window.__lanmaoFocusHost.getSnapshot().state.endTime);
        await page.locator('#pomodoro-close').tap();
        await page.locator('#pomodoro-panel').waitFor({state: 'hidden'});
        const badge = page.locator('#pomodoro-mini-time');
        await badge.waitFor();
        const before = await badge.evaluate(el => ({
            text: el.textContent, seconds: window.__lanmaoFocusHost.getSnapshot().state.remainingSeconds,
        }));
        await page.waitForFunction(({text, seconds}) =>
            document.querySelector('#pomodoro-mini-time').textContent !== text &&
            window.__lanmaoFocusHost.getSnapshot().state.remainingSeconds < seconds, before);
        assert.deepEqual(await page.evaluate(() => {
            const clock = window.__lanmaoFocusHost;
            const {isRunning, endTime} = clock.getSnapshot().state;
            return [isRunning, endTime, clock.getActiveTimerCount(), document.querySelector('#pomodoro-panel').hidden];
        }), [true, end, 1, true]);
        const secondary = page.locator('.home-secondary-action');
        assert.equal(await secondary.getAttribute('href'), '/reader.html?book=flow');
        assert.equal(await page.locator('.home-primary-action').getAttribute('href'), '/study/#focus');
        await go('/study/');
        const child = page.frameLocator('iframe[data-shell-pane="study"]');
        await child.locator('#study-actions[data-primary=clock]').waitFor();
        await page.locator('#shell-audio-bar').waitFor();
        await page.evaluate(() => Promise.all(document.querySelector('#shell-audio-bar').getAnimations()
            .filter(animation => animation.animationName === 'shellBarIn').map(animation => animation.finished)));
        for (const [width,height] of [[320,640],[360,665],[390,844],[412,730],[768,1024],[740,360]]) {
            await page.setViewportSize({width,height});
            await settleLayout(page);
            const result = await page.evaluate(() => {
                const frame = document.querySelector('iframe[data-shell-pane="study"]');
                const stage = frame.getBoundingClientRect();
                const player = document.querySelector('#shell-audio-bar');
                const bar = player.getBoundingClientRect();
                const dock = document.querySelector('.mobile-dock').getBoundingClientRect();
                const controls = [...frame.contentDocument.querySelectorAll('#focus .focus-controls button')];
                const inside = [...player.querySelectorAll('button')].every(el => {
                    const b = el.getBoundingClientRect();
                    return b.left >= 0 && b.right <= innerWidth && b.width >= 44 && b.height >= 44 &&
                        document.elementFromPoint(b.x + b.width / 2,b.y + b.height / 2)?.closest('button') === el;
                });
                return [
                    bar.left >= 0 && bar.right <= innerWidth && bar.top >= stage.bottom && bar.bottom <= dock.top,
                    inside, controls.length,
                    innerWidth > innerHeight || controls.every(el => {
                        const b = el.getBoundingClientRect();
                        return b.top >= 0 && b.bottom <= stage.height + 0.1 && b.width >= 44 && b.height >= 44;
                    }),
                ];
            });
            assert.deepEqual(result, [true,true,5,true], 'layout at ' + width);
        }
        await page.setViewportSize({width:360,height:665});
        await page.locator('#shell-audio-bar .shell-audio-close').tap();
        await page.locator('#shell-audio-bar').waitFor({state:'hidden'});
        await go('/reader.html');
        await settleLayout(page);
        assert.equal(await page.locator('#shell-audio-bar').isVisible(), false);
        await go('/desk.html');
        await page.locator('#pomodoro-toggle').tap();
        await page.locator('#pomodoro-reset').tap();
        await page.waitForFunction(() => document.querySelector('.home-secondary-action').getAttribute('href') === '/study/');
        assert.equal(await page.locator('.home-primary-action').getAttribute('href'), '/reader.html?book=flow');
    });

    await scenario('slow page can be abandoned without a late overlay', 320, async (page,open) => {
        await open('/desk.html');
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route('**/study/?shell=1', async route => {
            await gate;
            await route.fulfill({path:resolve(dist, 'study/index.html'),contentType:'text/html; charset=utf-8'});
        }, {times:1});
        await page.locator('.mobile-dock a[href="/study/"]').tap();
        const notice = page.locator('.shell-notice');
        await notice.getByRole('button', {name:'返回书房'}).waitFor({timeout:13000});
        assert.match(await notice.innerText(), /加载较慢/);
        await notice.getByRole('button', {name:'返回书房'}).tap();
        release();
        await page.waitForFunction(() => window.__lanmaoShellApi.panes.get('study')?.ready);
        assert.equal(await notice.isVisible(), false);
        assert.equal(await page.evaluate(() => window.__lanmaoShellApi.activeKey), 'home');
        await page.locator('.mobile-dock a[href="/study/"]').tap();
        await page.frameLocator('iframe[data-shell-pane="study"]').locator('#study-goal').waitFor();
        assert.equal(await notice.isVisible(), false);
    });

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
        await page.evaluate(() => { window.fixture.started = true; });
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

    async function typeSearch(page, value) {
        await page.evaluate(val => {
            const input = document.getElementById('reader-inbook-search-input');
            input.value = val;
            input.dispatchEvent(new Event('input'));
        }, value);
    }
    await scenario('bounded frequent word in short book', 360, async (page, open) => {
        await open('/study/');
        await page.evaluate(async () => {
            const {createReaderBookDb} = await import('/lib/reader-book-db.mjs');
            const db = createReaderBookDb({dbName: 'lanmao_reader_db_v1:account:00000000-0000-4000-8000-000000000001'});
            const chapters = [{title: '重复字词', content: ['学习'.repeat(8000)]}];
            if (!await db.saveBook({id: 'short', title: '检索上限', chapters})) throw Error('写入测试书失败');
        });
        await open('/reader.html?book=short');
        await page.waitForFunction(() => document.querySelector('#reader-content p')?.textContent.includes('学习'));
        await typeSearch(page, '学');
        await page.waitForFunction(() => document.querySelector('.search-result-card'));
        assert.equal(await page.locator('.search-result-card').count(), 40);
        const more = page.locator('.search-results-more');
        await page.evaluate(() => document.querySelector('.search-results-more').click());
        assert.equal(await page.locator('.search-result-card').count(), 80);
        assert.equal(await page.locator('.search-chapter-group').count(), 1);
        await page.evaluate(() => {
            const button = document.querySelector('.search-results-more');
            for (let i = 0; i < 15 && button.isConnected; i++) button.click();
        });
        assert.equal(await more.count(), 0);
        assert.equal(await page.locator('.search-result-card').count(), 500);
        assert.equal(await page.locator('#search-count-badge').textContent(), '500+');
    });

    await scenario('cancel stale batch, retry unavailable data and locate a late chapter', 390, async (page, open) => {
        await page.emulateMedia({reducedMotion: 'reduce'});
        await prepareSlowBook(page, open, 'slide');
        await page.evaluate(async () => {
            const {createReaderBookDb} = await import('/lib/reader-book-db.mjs');
            const db = createReaderBookDb({dbName: 'lanmao_reader_db_v1:account:00000000-0000-4000-8000-000000000001'});
            const chapters = Array.from({length: 31}, (_, i) => ({
                title: '长书章节' + i,
                content: ['正文内容'.repeat(600), '定位第' + i + '章', i === 4 ? '样'.repeat(500) : i === 28 ? '样' : ''],
            }));
            if (!await db.saveBook({id: 'slow', title: '分批测试', chapters})) throw Error('写入测试书失败');
        });
        await page.addInitScript(() => {
            const original = IDBObjectStore.prototype.get;
            window.chapterReads = [];
            IDBObjectStore.prototype.get = function (key) {
                if (this.name === 'book_chapters') window.chapterReads.push(key);
                return original.call(this, key);
            };
        });
        await open('/reader.html?book=slow');
        await page.waitForFunction(() => document.querySelector('#reader-content p')?.textContent);
        await typeSearch(page, '定位第15章');
        await page.waitForFunction(() => window.fixture.release);
        assert.equal(await page.evaluate(() => window.chapterReads.includes('slow::27')), false);
        await typeSearch(page, '定位第27章');
        await page.waitForFunction(() => document.querySelector('[data-match-id="m-27-0"]'));
        await page.evaluate(() => window.fixture.release());
        await page.waitForTimeout(120);
        assert.equal(await page.locator('.search-result-card').getAttribute('data-match-id'), 'm-27-0');
        assert.equal(await page.evaluate(() => window.chapterReads.filter(k => k === 'slow::27').length), 1);
        await page.evaluate(() => { window.fixture.started = false; window.fixture.release = null; });
        await typeSearch(page, '样');
        await page.waitForFunction(() => window.fixture.release);
        await page.evaluate(() => window.fixture.release(true));
        await page.waitForFunction(() => document.querySelector('#reader-inbook-search-results .reader-load-error button'));
        await page.evaluate(() => document.querySelector('#reader-inbook-search-results .reader-load-error button').click());
        await page.waitForFunction(() => document.querySelector('#search-count-badge')?.textContent === '500+');
        const before = await page.evaluate(() => window.chapterReads.length);
        await typeSearch(page, '正文');
        await page.waitForFunction(() => document.querySelector('.search-result-card .search-snippet-match')?.textContent === '正文');
        assert.ok(await page.evaluate(start => window.chapterReads.length - start <= 12, before));
        await typeSearch(page, '定位第27章');
        await page.waitForFunction(() => document.querySelector('.search-result-card[data-match-id="m-27-0"]'));
        const countReads = () => page.evaluate(() => window.chapterReads.filter(k => k === 'slow::27').length);
        const times = await countReads();
        await page.evaluate(() => document.querySelector('.search-result-card').click());
        await page.waitForFunction(() => document.querySelector('mark.reader-search-hit.active'));
        assert.equal(await page.locator('mark.reader-search-hit.active').textContent(), '定位第27章');
        assert.equal(await countReads(), times + 1);
    });

    await scenario('narrow drawer buttons, volume guard, native Back and focus', 320, async (page, open) => {
        await page.emulateMedia({reducedMotion: 'reduce'});
        await open('/reader.html?book=prince');
        await page.waitForFunction(() => document.querySelector('#reader-content p')?.textContent);
        await page.evaluate(() => {
            const button = document.getElementById('btn-toggle-volume-flip');
            if (button.getAttribute('aria-pressed') !== 'true') button.click();
        });
        await page.tap('#zone-menu');
        await page.tap('#reader-btn-toc');
        assert.equal(await page.evaluate(() => window.__lanmaoVolumeKey('VolumeDown')), false);
        for (const tab of ['bookmarks', 'highlights', 'toc', 'search']) {
            await page.tap('#tab-btn-' + tab);
            assert.equal(await page.getAttribute('#tab-btn-' + tab, 'aria-selected'), 'true');
        }
        await page.locator('#reader-inbook-search-input').fill('的');
        await page.waitForFunction(() => document.querySelector('.search-result-card'));
        assert.ok(await page.evaluate(() => {
            const drawer = document.querySelector('#drawer-toc').getBoundingClientRect();
            return [...document.querySelectorAll('#drawer-toc .drawer-header button')].every(btn => {
                const r = btn.getBoundingClientRect();
                return r.left >= drawer.left && r.right <= drawer.right && r.width >= 44 && r.height >= 44;
            });
        }));
        assert.equal(await page.evaluate(() => window.__lanmaoHandleBack()), true);
        assert.equal(await page.isVisible('#drawer-toc'), false);
        assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('reader-stage')).pointerEvents), 'auto');
        await page.locator('#reader-btn-toc').focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        assert.equal(await page.isVisible('#drawer-toc'), false);
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'reader-btn-toc');
    });

    async function preparePdf(page, open, mode = 'scroll', {large = false, seedOnly = false, pageCount = 8} = {}) {
        await open('/study/');
        await page.evaluate(async ({mode, large, pageCount}) => {
            const {createReaderBookDb} = await import('/lib/reader-book-db.mjs');
            const suffix = ':account:00000000-0000-4000-8000-000000000001';
            const db = createReaderBookDb({dbName: 'lanmao_reader_db_v1' + suffix});
            const pages = Array.from({length: pageCount}, (_, i) => i + 3);
            const mediaBox = large ? '4800 6800' : '420 600';
            const objects = [
                '<< /Type /Catalog /Pages 2 0 R >>',
                '<< /Type /Pages /Kids [' + pages.map(i => i + ' 0 R').join(' ') + '] /Count ' + pageCount + ' >>',
                ...pages.map(() => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + mediaBox + '] /Resources << >> >>'),
            ];
            const offsets = [];
            let pdf = '%PDF-1.4\n';
            for (const obj of objects) {
                offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n \n');
                pdf += offsets.length + ' 0 obj\n' + obj + '\nendobj\n';
            }
            const start = pdf.length;
            const size = objects.length + 1;
            pdf += 'xref\n0 ' + size + '\n0000000000 65535 f \n' + offsets.join('') +
                'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
            if (!await db.saveBook({id: 'paper', title: '合成测试文档', format: 'pdf', chapters: [{title: '测试文档', page: 1}],
                pdfData: new TextEncoder().encode(pdf).buffer})) throw Error('写入测试 PDF 失败');
            const save = (key, value) => localStorage.setItem('lanmao_reader_' + key + suffix, JSON.stringify(value));
            save('settings_v1', {animMode: mode});
            save('book_progress_v2', {paper: {chapterIndex: 2, page: 3, totalPages: pageCount, mode: 'scroll', scrollRatio: 0}});
        }, {mode, large, pageCount});
        if (seedOnly) return;
        await open('/reader.html?book=paper');
        if (mode === 'scroll') {
            await page.locator('#pdf-flipbook-container .reader-load-error button').click();
        }
        await page.waitForFunction(total => document.getElementById('reader-header-chapter')?.textContent.includes('/ ' + total + ' 页'), pageCount);
    }

    async function pdfState(page) {
        return page.evaluate(() => {
            const slider = document.getElementById('reader-page-slider');
            const saved = JSON.parse(localStorage.getItem('lanmao_reader_book_progress_v2:account:00000000-0000-4000-8000-000000000001')).paper;
            return {page: saved.page, chapter: saved.chapterIndex, total: saved.totalPages,
                label: document.getElementById('reader-footer-info').textContent,
                pct: document.getElementById('reader-footer-percent').textContent,
                min: slider.min, max: slider.max, current: slider.value};
        });
    }

    for (const mode of ['scroll', 'slide']) {
        await scenario('PDF retry, scrub, reload and keyboard after ' + mode, 390, async (page, open) => {
            await page.emulateMedia({reducedMotion: 'reduce'});
            if (mode === 'scroll') {
                await page.route('**/lib/pageflipopen/pageflipopen.js*', route => route.abort(), {times: 1});
            }
            await preparePdf(page, open, mode);
            const start = {page: 3, chapter: 2, total: 8, label: '第 3 / 8 页', pct: '38%', min: '1', max: '8', current: '3'};
            assert.deepEqual(await pdfState(page), start);
            const canvas = page.locator('#pdf-flipbook-container canvas:visible').first();
            await canvas.tap();
            await page.waitForFunction(() => !document.querySelector('#reader-bottombar').classList.contains('menu-hidden'));
            await page.locator('#reader-btn-toc').tap();
            await page.waitForFunction(() => document.querySelector('#drawer-toc:not([hidden])'));
            await page.locator('#close-toc').tap();
            await page.waitForFunction(() => !document.querySelector('#drawer-toc:not([hidden])'));
            await page.evaluate(() => { document.activeElement.blur(); document.querySelector('#btn-toggle-sound').click(); });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
            assert.deepEqual(await pdfState(page), start);
            await page.evaluate(() => {
                const slider = document.getElementById('reader-page-slider');
                for (const page of [1, 4, 7, 6]) {
                    slider.value = String(page);
                    slider.dispatchEvent(new Event('input'));
                }
            });
            assert.equal((await pdfState(page)).page, 3);
            await page.evaluate(() => document.getElementById('reader-page-slider').dispatchEvent(new Event('change')));
            await page.waitForFunction(() => document.getElementById('reader-footer-info').textContent === '第 6 / 8 页');
            const target = {...start, page: 6, chapter: 5, label: '第 6 / 8 页', pct: '75%', current: '6'};
            assert.deepEqual(await pdfState(page), target);
            await page.reload();
            await page.waitForFunction(() => document.getElementById('reader-header-chapter')?.textContent.includes('/ 8 页'));
            assert.deepEqual(await pdfState(page), target);
            await page.keyboard.press('ArrowLeft');
            await page.waitForFunction(() => document.getElementById('reader-footer-info').textContent === '第 5 / 8 页');
            assert.equal((await pdfState(page)).page, 5);
            await page.keyboard.press('End');
            await page.waitForFunction(() => document.getElementById('reader-footer-info').textContent === '第 8 / 8 页');
            assert.equal((await pdfState(page)).pct, '100%');
        });
    }

    await scenario('PDF without WebGL and modern Promise APIs, long table of contents', 390, async (page, open) => {
        await page.addInitScript(() => {
            if (!location.pathname.startsWith('/reader')) return;
            delete Promise.withResolvers;
            Object.defineProperty(window, 'WebGL2RenderingContext', {value: undefined});
            Object.defineProperty(window, 'Worker', {value: undefined});
            Object.defineProperty(window, 'structuredClone', {value: undefined});
        });
        await preparePdf(page, open, 'slide', {pageCount: 307});
        assert.equal(await page.locator('#reader-toc-list .toc-item').count(), 0);
        const canvas = page.locator('#pdf-flipbook-container canvas:visible').first();
        assert.equal(await canvas.evaluate(node => !!node.getContext('2d')), true);
        await page.evaluate(() => document.getElementById('reader-btn-toc').click());
        const list = page.locator('#reader-toc-list');
        assert.equal(await list.locator('.toc-item').count(), 100);
        await list.locator('.toc-range').selectOption('300');
        assert.equal(await list.locator('.toc-item').count(), 7);
        await list.locator('.toc-item').last().click();
        await page.waitForFunction(() => document.getElementById('reader-footer-info').textContent === '第 307 / 307 页');
        assert.equal((await pdfState(page)).chapter, 306);
        await page.reload();
        await page.waitForFunction(() => document.getElementById('reader-footer-info').textContent === '第 307 / 307 页');
        await page.evaluate(() => document.getElementById('reader-btn-toc').click());
        assert.equal(await list.locator('.toc-item.active').textContent(), '第 307 页');
    });

    async function observePdf(page) {
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'deviceMemory', {value: 8, configurable: true});
        });
        await page.route('**/lib/pageflipopen/pageflipopen.js*', async route => {
            const response = await route.fetch();
            const body=await response.text();
            await route.fulfill({response,body:body + `
window.PageFlipOpen = class extends window.PageFlipOpen {
    constructor(...args) {
        super(...args);
        window.pdfMeter = {instance:this, loader:this._loader, frames:0};
        const renderer = this._animator._renderer;
        const render = renderer.render.bind(renderer);
        renderer.render = (...a) => {window.pdfMeter.frames++; return render(...a)};
    }
};
`});
        });
    }
    async function meter(page) {
        return await page.evaluate(() => {
            const {instance,loader,frames}=window.pdfMeter;
            const sizes=[...loader._cache.values()].map(t=>[t.image.width,t.image.height]);
            return {current:instance.currentPage, total:instance.totalPages,frames,cache:sizes.length,
                pixels:sizes.reduce((n,d)=>n+d[0]*d[1],0),size:sizes[0],
                pending:loader._pending.size, destroyed:instance._destroyed, documentOpen:!!loader._pdf};
        });
    }

    await scenario('delayed PDF texture and rapid navigation',390,async(page,open)=>{
        await page.emulateMedia({reducedMotion:'reduce'});
        await observePdf(page);
        await preparePdf(page,open,'slide');
        await page.waitForFunction(()=>window.pdfMeter.loader._pending.size===0);
        await page.evaluate(()=>{
            const {loader,instance}=window.pdfMeter;
            const original=loader._renderVirtualPage.bind(loader);
            loader._renderVirtualPage = async n => {
                if (n === 8) await new Promise(resolve=>{ window.pdfMeter.resume = resolve; });
                return original(n);
            };
            instance.flipTo(8);
        });
        await page.waitForFunction(()=>window.pdfMeter.resume);
        await page.waitForTimeout(140);
        await page.evaluate(()=>window.pdfMeter.resume());
        await page.waitForFunction(()=>window.pdfMeter.loader._cache.has(8)&&window.pdfMeter.instance.currentPage===8);
        await settleLayout(page);
        const result=await page.evaluate(()=>{
            const {loader,instance}=window.pdfMeter;
            const shown=instance._animator._leftMesh.material.map;
            return {current:instance.currentPage,blank:!shown,matched:!!shown&&shown===loader._cache.get(8)};
        });

        assert.equal(result.matched,true);
    });

    await scenario('oversized PDF, bounded cache and latest navigation', 390, async (page,open)=>{
        await page.emulateMedia({reducedMotion:'reduce'});
        await observePdf(page);
        await preparePdf(page,open,'slide',{large:true});
        await page.waitForFunction(()=>window.pdfMeter.loader._pending.size===0&&window.pdfMeter.frames>0);
        await page.waitForTimeout(180);
        const idle = (await meter(page)).frames;
        await page.waitForTimeout(400);
        assert.equal((await meter(page)).frames, idle, '静止时应停止连续 WebGL 绘制');
        await page.evaluate(async()=>{
            const {instance,loader}=window.pdfMeter;
            for (const n of [1,2,3,4,5,6,7,8]) await loader.getTexture(n);
            instance.flipTo(7);
            instance.flipTo(1);
            instance.flipTo(5);
        });
        await page.waitForFunction(()=>window.pdfMeter.instance.currentPage===5&&!window.pdfMeter.instance.isAnimating&&window.pdfMeter.loader._pending.size===0);
        const info=await meter(page);

        assert.ok(info.pixels<=8*1024*1024);
        assert.ok(info.cache<=6);
        await page.evaluate(() => window.dispatchEvent(new Event('lanmao-trim-memory')));
        await page.waitForFunction(() => window.pdfMeter.loader._cache.size === 1);
        assert.equal(await page.evaluate(() => window.pdfMeter.loader._cache.has(5)), true);
        await page.evaluate(()=>{const {instance}=window.pdfMeter;instance.next();instance.next()});
        await page.waitForFunction(()=>window.pdfMeter.instance.currentPage===7);
        assert.equal((await pdfState(page)).page,7);
    });

    await scenario('wide PDF spread, rotate, close',1024,async(page,open)=>{
        await page.emulateMedia({reducedMotion:'reduce'});
        await observePdf(page);
        await preparePdf(page,open,'slide');
        await page.waitForFunction(()=>window.pdfMeter.loader._pending.size===0 && window.pdfMeter.frames>0);
        const renderState=()=>page.evaluate(()=>{
            const {instance,loader}=window.pdfMeter;
            const a=instance._animator;
            const find=mesh=>mesh?.visible ? [...loader._cache].find(([,t])=>t===mesh.material.map)?.[0]||-1:0;
            return [instance.layout,instance.currentPage,find(a._leftMesh),find(a._rightMesh)];
        });
        assert.deepEqual(await renderState(),['double',2,2,3]);
        await page.evaluate(()=>window.pdfMeter.instance.flipTo(7));
        await page.waitForFunction(()=>window.pdfMeter.instance.currentPage===6);
        await settleLayout(page);
        assert.deepEqual(await renderState(),['double',6,6,7]);
        await page.setViewportSize({width:410,height:710});
        await page.waitForFunction(()=>window.pdfMeter.instance.layout==='single'&&window.pdfMeter.loader._pending.size===0);
        await settleLayout(page);
        assert.deepEqual(await renderState(),['single',6,6,0]);
        await page.evaluate(()=>window.pdfMeter.instance.flipTo(5));
        await page.waitForFunction(()=>window.pdfMeter.instance.currentPage===5);
        await page.setViewportSize({width:1024,height:818});
        await page.waitForFunction(()=>window.pdfMeter.instance.layout==='double'&&window.pdfMeter.loader._pending.size===0);
        await settleLayout(page);
        assert.deepEqual(await renderState(),['double',4,4,5]);
        await page.evaluate(()=>window.__lanmaoHandleBack());
        await page.waitForFunction(()=>window.pdfMeter.instance._destroyed);
        assert.equal((await meter(page)).cache,0);
    });

    await scenario('close PDF before worker finishes',390,async(page,open)=>{
        await observePdf(page);
        await preparePdf(page,open,'slide',{seedOnly:true});
        await page.addInitScript(()=>{
            const C=window.Worker;
            window.openedWorkers=0;
            window.Worker = class extends C {
                constructor(...args){super(...args);window.openedWorkers++;}
                terminate(){window.openedWorkers--;super.terminate();}
            };
        });
        let unblock;
        const pause=new Promise(resolve=>{unblock=resolve});
        await page.route('**/pdf.worker.mjs*',async route=>{await pause;await route.continue()});
        try {
            await open('/reader.html?book=paper');
            await page.waitForFunction(()=>window.pdfMeter&&window.openedWorkers>0);
            await page.evaluate(()=>window.__lanmaoHandleBack());
            await page.waitForFunction(()=>window.pdfMeter.instance._destroyed);
        } finally {unblock()}
        await page.waitForFunction(()=>window.openedWorkers===0);
        assert.equal((await meter(page)).documentOpen,false);
        assert.equal((await meter(page)).cache,0);
        assert.equal(await page.isVisible('#view-bookshelf'),true);
    });

    await scenario('file with a misleading PDF name', 360, async(page,open)=>{
        await open('/reader.html');
        await page.waitForFunction(()=>document.body.hasAttribute('data-reader-ready')&&window.fixture.stores.includes('books_meta'));
        await page.locator('#shelf-file-input').setInputFiles({name:'not-a-book.pdf',mimeType:'application/pdf',buffer: Buffer.from('<!doctype html><h1>Not a PDF</h1>')});
        await page.waitForFunction(()=>document.querySelector('#view-bookshelf').hidden || document.body.textContent.includes('缺少有效的 PDF 文件头'));
        const count=await page.evaluate(async()=>{
            const {createReaderBookDb}=await import('/lib/reader-book-db.mjs');
            const db=createReaderBookDb({dbName:'lanmao_reader_db_v1:account:00000000-0000-4000-8000-000000000001'});
            return (await db.listBookMeta()).filter(book=>book.format==='pdf').length;
        });

        assert.equal(count,0);
        assert.ok(await page.isVisible('#view-bookshelf'));
        assert.equal(await page.locator('#shelf-file-input').inputValue(), '');
    });

    await scenario('shared sound favorites',390,async(page,open,go)=>{
        await open('/desk.html');
        await page.waitForFunction(()=>window.__lanmaoAmbientHost && !document.querySelector('[data-save-mix]').disabled);
        await page.evaluate(()=>{
            document.querySelector('[data-mix-name]').value='雨天';
            document.querySelector('[data-save-mix]').click();
        });
        await page.waitForFunction(()=>document.querySelector('[data-favorites]').textContent.includes('雨天'));
        await go('/study/');
        const area=page.frameLocator('iframe[data-shell-pane="study"]');
        await area.locator('[data-mix-name]').waitFor({state:'attached'});
        await area.locator('[data-mix-name]').evaluate(el=>{el.value='夜读';el.parentElement.querySelector('button').click();});
        const local=await area.locator('[data-favorites]').textContent();
        const home=await page.locator('[data-favorites]').textContent();
        assert.match(local,/雨天/);assert.match(home,/夜读/);
        await area.locator('[aria-label="移除收藏 雨天"]').evaluate(el => el.click());
        assert.doesNotMatch(await page.locator('[data-favorites]').textContent(), /雨天/);
        assert.match(await page.locator('[data-favorites]').textContent(), /夜读/);
    });

    await scenario('reader-first mixer reuses audio and follows focus', 360, async (page, open, go) => {
        await page.addInitScript(() => {
            const Context = window.AudioContext;
            window.audioContexts = 0;
            window.audioStarts = 0;
            window.layerGains = [];
            window.AudioContext = class extends Context {
                constructor(...args) { super(...args); window.audioContexts++; }
                createGain() {
                    const gain = super.createGain();
                    const connect = gain.connect.bind(gain);
                    gain.connect = (...args) => {
                        // 每层音量节点现在可能先接滤波器或声像节点，再接扬声器。
                        const next = args[0];
                        if (next === this.destination || next instanceof BiquadFilterNode || next instanceof StereoPannerNode) {
                            window.layerGains.push(gain.gain);
                        }
                        return connect(...args);
                    };
                    return gain;
                }
                createBufferSource() {
                    const node = super.createBufferSource();
                    const start = node.start.bind(node);
                    node.start = (...args) => { window.audioStarts++; return start(...args); };
                    return node;
                }
            };
        });
        await open('/reader.html');
        await page.waitForFunction(() => window.__lanmaoAmbientHost);
        await page.evaluate(() => window.__lanmaoAmbientHost.playScene('night-train'));
        await page.waitForFunction(() => window.__lanmaoAmbientHost.getSnapshot().state === 'playing');
        await go('/study/');
        const area = page.frameLocator('iframe[data-shell-pane="study"]');
        await area.locator('[data-save-mix]:enabled').waitFor({state:'attached'});
        assert.deepEqual(await page.evaluate(() => [window.audioContexts, window.audioStarts]), [1,3]);
        await area.locator('[data-drift]').evaluate(el => el.click());
        await area.locator('[data-focus-arc]').evaluate(el => el.click());
        await area.locator('.mix-track input').last().evaluate(el => {
            el.value = '23';
            el.dispatchEvent(new Event('input', {bubbles:true}));
        });
        const snap = await page.evaluate(() => window.__lanmaoAmbientHost.getSnapshot());
        assert.equal(snap.mix.tracks[1].level, 23);
        assert.equal(snap.mix.focusArc, true);
        assert.equal(snap.mix.sceneId, null);
        assert.equal(await area.locator('.mix-track select').last().evaluate(
            el => el.querySelector('option[value="rain-light"]').disabled), true);
        await page.evaluate(() => {
            window.targets = [];
            for (const gain of window.layerGains) {
                const set = gain.setTargetAtTime.bind(gain);
                gain.setTargetAtTime = (volume, ...args) => { window.targets.push(volume); return set(volume, ...args); };
            }
            window.__lanmaoFocusHost = {getSnapshot: () => ({state:{isRunning:true, mode:'focus', endTime:Date.now()+600000}})};
            window.dispatchEvent(new CustomEvent('lanmao-focus-state'));
        });
        assert.match(await area.locator('[data-arc-note]').textContent(), /沉浸/);
        const values = await page.evaluate(() => window.targets);
        assert.equal(values.length, 3);
        assert.ok(Math.abs(values[0] - snap.volume / 100 / 1.75) < .0001);
        assert.ok(Math.abs(values[1] / values[0] - .52 * .75) < .0001);
        assert.ok(Math.abs(values[2] / values[0] - .23 * .28) < .0001);
        await page.evaluate(() => window.__lanmaoAmbientHost.pause());
        assert.equal(await page.evaluate(() => window.__lanmaoAmbientHost.getSnapshot().state), 'paused');
        assert.equal(await area.locator('.mix-track input').last().inputValue(), '23');
    });

    await scenario('pause and resume across panes when clock storage is full', 390, async (page, open, go) => {
        await open('/desk.html');
        await page.waitForFunction(() => window.__lanmaoFocusHost);
        await page.evaluate(() => {
            const set = Storage.prototype.setItem;
            window.allowClockWrites = () => { Storage.prototype.setItem = set; };
            Storage.prototype.setItem = function (key, value) {
                if (key.startsWith('lanmao_focus_v3_')) throw new DOMException('Full', 'QuotaExceededError');
                return set.call(this, key, value);
            };
        });
        await page.locator('#focus-main-start').click();
        await page.waitForFunction(() => window.__lanmaoFocusHost.getSnapshot().unsaved);
        assert.equal(await page.locator('.home-primary-action').getAttribute('href'), '/study/#focus');
        await go('/study/#focus');
        const area = page.frameLocator('iframe[data-shell-pane="study"]');
        await area.locator('#focus-main-start').click();
        await page.waitForFunction(() => !window.__lanmaoFocusHost.getSnapshot().state.isRunning);
        assert.match(await area.locator('#focus-storage-status').textContent(), /暂时无法保存/);
        await page.evaluate(() => window.allowClockWrites());
        await area.locator('#focus-main-start').click();
        await page.waitForFunction(() => {
            const {state, key, unsaved} = window.__lanmaoFocusHost.getSnapshot();
            return !unsaved && state.isRunning && JSON.parse(localStorage.getItem(key)).endTime === state.endTime;
        });
        const end = await page.evaluate(() => window.__lanmaoFocusHost.getSnapshot().state.endTime);
        await page.reload();
        await page.waitForFunction(() => window.__lanmaoFocusHost);
        assert.equal(await page.evaluate(() => window.__lanmaoFocusHost.getSnapshot().state.endTime), end);
    });

    await scenario('resume paused focus despite bad book history', 320, async (page, open, go) => {
        await page.addInitScript(() => {
            const uid = '00000000-0000-4000-8000-000000000001';
            localStorage.setItem('lanmao_focus_v3_' + uid, JSON.stringify({mode:'focus', isRunning:false, remainingSeconds:750}));
            localStorage.setItem('lanmao_reader_progress_v1:account:' + uid, '{broken');
        });
        await open('/desk.html');
        await page.waitForFunction(() => window.__lanmaoFocusHost);
        const cta = page.locator('.home-primary-action');
        assert.equal(await cta.getAttribute('href'), '/study/#focus');
        assert.match(await cta.textContent(), /继续专注/);
        await go('/study/');
        const pane = page.frameLocator('iframe[data-shell-pane="study"]');
        await pane.locator('#study-fields:enabled').waitFor({state:'attached'});
        // actions 栏与 data-primary 可能晚于 fields 就绪一拍写入，等属性出现再断言，避免偶发读到 null
        await pane.locator('#study-actions[data-primary="clock"]').waitFor({state:'attached'});
        assert.equal(await pane.locator('#study-actions').getAttribute('data-primary'), 'clock');
        await pane.locator('#focus-main-timer', {hasText:'12:30'}).waitFor({state:'attached'});
        assert.equal(await pane.locator('#focus-main-timer').textContent(), '12:30');
    });

    await scenario('study daily stats chart reflects focus history', 390, async (page, open, go) => {
        await page.addInitScript(() => {
            const uid = '00000000-0000-4000-8000-000000000001';
            const d = new Date(), pad = n => String(n).padStart(2, '0');
            const ym = d.getFullYear() + '-' + pad(d.getMonth() + 1);
            const daily = {};
            for (const [day, sec] of [[3, 3600], [8, 1500]]) daily[ym + '-' + pad(day)] = sec;
            daily[ym + '-' + pad(d.getDate())] = 600;
            const prev = new Date(d.getFullYear(), d.getMonth() - 1, 15);
            const pym = prev.getFullYear() + '-' + pad(prev.getMonth() + 1);
            daily[pym + '-15'] = 1800;
            localStorage.setItem('lanmao_focus_v3_' + uid, JSON.stringify({mode:'focus', remainingSeconds:1500, isRunning:false, endTime:0, sound:true, date:ym+'-'+pad(d.getDate()), completedCount:0, totalMinutes:0, daily, phaseElapsed:0}));
        });
        await open('/desk.html');
        await go('/study/');
        const pane = page.frameLocator('iframe[data-shell-pane="study"]');
        await pane.locator('#study-daily-chart span').first().waitFor({state:'attached'});
        const bars = await pane.locator('#study-daily-chart span').count();
        assert.ok(bars >= 28 && bars <= 31, '每日一格，实际 ' + bars);
        const month = await pane.locator('#study-daily-month').textContent();
        assert.match(month, /年/); assert.match(month, /月/);
        const summary = await pane.locator('#study-daily-summary').textContent();
        assert.match(summary, /合计/); assert.match(summary, /1 小时/);
        await pane.locator('#study-daily-prev').click();
        const month2 = await pane.locator('#study-daily-month').textContent();
        assert.notEqual(month, month2);
        await pane.locator('#study-daily-now').waitFor({state:'visible'});
        await pane.locator('#study-daily-now').click();
        assert.equal(await pane.locator('#study-daily-month').textContent(), month);
    });

    await scenario('recover draft, export original damaged note and reimport intact notes', 390, async (page, open) => {
        const user = '00000000-0000-4000-8000-000000000001';
        const prefix = 'lanmao_study_notes_v1_' + user + '_';
        await open('/study/');
        await page.waitForFunction(() => !document.querySelector('#study-fields').disabled);
        await page.evaluate(({user,prefix}) => {
            const base = {goal:'',review:'',next:''};
            localStorage.setItem(prefix + '2020-01-01', '{broken');
            localStorage.setItem('lanmao_study_draft_v1_' + user + ':' + crypto.randomUUID(),
                JSON.stringify({day:'2020-01-02',base,values:{...base,goal:'保留的复习计划'},time:1}));
        }, {user,prefix});
        await page.reload();
        await page.waitForFunction(() => !document.querySelector('#study-draft').hidden);
        await page.locator('#study-restore').click();
        assert.equal(await page.locator('#study-goal').inputValue(), '保留的复习计划');
        await page.locator('#study-form').evaluate(form => form.requestSubmit());
        await page.waitForFunction(key => Boolean(localStorage.getItem(key)), prefix + '2020-01-02');
        await open('/reader.html');
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready') && window.fixture.stores.includes('books_meta'));
        const [file] = await Promise.all([
            page.waitForEvent('download'),
            page.locator('#shelf-btn-export-backup').evaluate(el => el.click()),
        ]);
        const chunks = [];
        for await (const chunk of await file.createReadStream()) chunks.push(chunk);
        const buffer = Buffer.concat(chunks);
        const data = JSON.parse(buffer.toString('utf8'));
        assert.equal(data.learning.find(row => row.type === 'note').value.goal, '保留的复习计划');
        assert.deepEqual(data.learningRecovery, [{type:'note',id:'2020-01-01',raw:'{broken'}]);
        await page.evaluate(prefix => {
            localStorage.removeItem(prefix + '2020-01-01');
            localStorage.removeItem(prefix + '2020-01-02');
        },prefix);
        let confirmation;
        page.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.accept(); });
        await page.setInputFiles('#shelf-backup-file-input', {name:'restore.json',mimeType:'application/json',buffer});
        await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.goal === '保留的复习计划', prefix + '2020-01-02');
        assert.match(confirmation, /1 项异常学习记录/);
        assert.equal(await page.evaluate(key => localStorage.getItem(key),prefix + '2020-01-01'), null);
    });

    await scenario('mail controls survive back navigation and ignore stale addresses', 360, async page => {
        await page.route('**/lib/vendor/supabase-js-2.39.0.mjs*', route => route.fulfill({
            contentType:'application/javascript',
            body:`export function createClient(){
                window.mailCount=0;
                return {auth:{
                    getSession:async()=>({data:{session:location.search==='?case=valid' ? {user:{id:'fixture'}} : null}}),
                    onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
                    resetPasswordForEmail:async()=>{window.mailCount++;return {}},
                    signUp:async()=>({data:{session:null}}),
                    resend:async()=>{window.mailCount++;return {}}
                }};
            }`,
        }));
        await page.goto(origin+'/login.html');
        await page.waitForFunction(() => window.mailCount === 0);
        await page.locator('#go-forgot').click();
        await page.locator('#forgot-email').fill('demo@example.invalid');
        await page.locator('#forgot-button').click();
        await page.waitForFunction(() => window.mailCount === 1 && document.querySelector('#forgot-button').textContent.includes('秒'));
        const keys = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('lanmao_auth_forgot_cooldown_')));
        assert.equal(keys.length, 1);
        assert.match(keys[0], /^lanmao_auth_forgot_cooldown_v2_[a-f0-9]{64}$/);
        await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}));
            const now = Date.now;
            Date.now = () => now()+64000;
            window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
        });
        await page.waitForFunction(() => !document.querySelector('#forgot-button').disabled);
        assert.equal(await page.evaluate(key => localStorage.getItem(key), keys[0]), null);
        await page.locator('#forgot-back').click();
        await page.locator('#go-register').click();
        await page.evaluate(() => {
            const form = document.getElementById('register-form');
            document.querySelector('#register-email').value = 'first@example.invalid';
            const simulated = crypto.randomUUID().replaceAll('-','').slice(0,12)+'A0';
            for (const el of form.querySelectorAll('[data-password-field]')) el.value = simulated;
            form.requestSubmit();
        });
        await page.locator('#resend-confirm').waitFor({state:'visible'});
        await page.locator('#register-email').fill('second@example.invalid');
        assert.equal(await page.locator('#resend-confirm').isVisible(), false);
        await page.locator('#resend-confirm').evaluate(el => el.click());
        assert.equal(await page.evaluate(() => window.mailCount), 1);
        await page.goto(origin+'/login.html?case=reset#type=recovery');
        await page.locator('#forgot-panel').waitFor({state:'visible'});
        assert.match(await page.locator('#forgot-status').textContent(), /过期/);
        assert.equal(await page.locator('#recovery-panel').isVisible(), false);
        await page.goto(origin+'/login.html?case=valid#type=recovery');
        await page.locator('#recovery-panel').waitFor({state:'visible'});
        assert.equal(await page.evaluate(() => window.mailCount), 0);
    });

    await scenario('Chinese search, short viewport and keyboard links', 320, async (page, open) => {
        await open('/desk.html');
        await page.keyboard.press('Control+k');
        const input = page.locator('#spotlight-input');
        await input.fill('学习');
        await page.setViewportSize({width:320,height:290});
        const ime = await input.evaluate(field => {
            const modal = document.querySelector('#spotlight-dialog');
            const key = (key, extra) => field.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true, cancelable:true, key, ...extra}));
            const start = document.querySelector('.spotlight-item.active');
            field.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
            const ignored = [key('ArrowDown'), key('Enter', {isComposing:true}), key('Enter')];
            const held = modal.open && start.classList.contains('active');
            field.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true}));
            return [held, ...ignored, key('Enter', {keyCode:229}), modal.open];
        });
        assert.deepEqual(ime, [true,true,true,true,true,true]);
        await input.fill('工具');
        const list = page.locator('#spotlight-results');
        assert.ok(await list.evaluate(el => { el.scrollTop = 999; return el.scrollTop; }) > 0);
        await input.fill('翻译');
        assert.ok(await list.evaluate(el => {
            const first = el.querySelector('.active').getBoundingClientRect(), box = el.getBoundingClientRect();
            return el.scrollTop === 0 && first.top >= box.top - 1 && first.bottom <= box.bottom + 1;
        }));
        const first = await list.locator('a').first().elementHandle();
        await input.press('ArrowUp');
        assert.equal(await list.locator('a').last().evaluate(a => a.classList.contains('active')), true);
        await list.evaluate(el => { el.style.maxHeight = '105px'; });
        await page.waitForFunction(() => {
            const box = document.querySelector('#spotlight-results').getBoundingClientRect();
            const row = document.querySelector('.spotlight-item.active').getBoundingClientRect();
            return row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
        });
        await list.evaluate(el => { el.style.removeProperty('max-height'); });
        await input.press('ArrowDown');
        assert.ok(await first.evaluate(a => a.isConnected && a.classList.contains('active')));
        for (const [word, link] of [['学习','/study/#focus'], ['学习备份','reader.html'], ['复习卡','/study/#review'], ['番茄钟','/study/#focus'], ['学习计划','/study/#study-plan'], ['复盘','/study/#study-plan']]) {
            await input.fill(word);
            assert.equal(await list.locator('a.active').getAttribute('href'), link);
        }
        await input.press('Enter');
        await page.waitForFunction(() => window.__lanmaoShellApi.activeKey === 'study' && location.hash === '#study-plan');
        assert.equal(await page.locator('#spotlight-dialog').isVisible(), false);
        await page.frameLocator('iframe[data-shell-pane="study"]').locator('#study-plan').waitFor();
    });

    await scenario('search from nested home and review empty states', 360, async (page, open, go) => {
        await open('/study/');
        await page.locator('#card-manager').waitFor();
        await go('/desk.html');
        const home = page.frameLocator('iframe[data-shell-pane="home"]');
        await home.locator('#spotlight-trigger').evaluate(el => el.click());
        const input = home.locator('#spotlight-input');
        await input.fill('复习卡');
        await input.press('Enter');
        await page.waitForFunction(() => window.__lanmaoShellApi.activeKey === 'study' && location.hash === '#review');
        const guide = page.locator('#review-guide');
        await guide.waitFor();
        assert.match(await guide.innerText(), /提问/);
        await page.evaluate(() => {
            const key = 'lanmao_review_card:00000000-0000-4000-8000-000000000001:test';
            localStorage.setItem(key, JSON.stringify({question:'测试问题', quote:'测试段落', due:'2099-12-30'}));
            window.dispatchEvent(new Event('lanmao-cards-changed'));
        });
        assert.match(await guide.innerText(), /没有到期/);
        await page.evaluate(() => {
            const key = 'lanmao_review_card:00000000-0000-4000-8000-000000000001:test';
            localStorage.setItem(key, JSON.stringify({question:'测试问题', quote:'测试段落', due:'2001-01-01'}));
            window.dispatchEvent(new Event('lanmao-cards-changed'));
        });
        assert.equal(await guide.isVisible(), false);
        await page.locator('#review-today').click();
        assert.equal(await page.locator('#review-question').innerText(), '测试问题');
    });

    await scenario('dynamic weather toggle, stage advance, cross-page sync and sleep fade', 360, async (page, open, go) => {
        await open('/desk.html');
        await go('/study/');
        const area = page.frameLocator('iframe[data-shell-pane="study"]');
        await area.locator('[data-save-mix]:enabled').waitFor({state:'attached'});
        await area.locator('.mix-fine > summary').click();
        assert.equal(await area.locator('[data-weather]').isChecked(), false);
        assert.equal(await area.locator('[data-weather-bar]').isHidden(), true);

        await area.locator('[data-scene="stream"]').evaluate(el => el.click());
        await page.waitForFunction(() => window.__lanmaoAmbientHost.getSnapshot().state === 'playing');

        await area.locator('[data-weather]').evaluate(el => el.click());
        await area.locator('[data-weather-fast]').evaluate(el => el.click());
        await area.locator('[data-weather-bar]').waitFor({state: 'visible'});
        const stage1 = await area.locator('[data-weather-stage]').textContent();
        assert.match(stage1, /林间过雨/);

        await area.locator('[data-weather-next]').evaluate(el => el.click());
        const stage2 = await area.locator('[data-weather-stage]').textContent();
        assert.notEqual(stage2, stage1);

        await area.locator('[data-mix-name]').evaluate(el => {
            el.value = '森林过雨';
            el.parentElement.querySelector('button').click();
        });
        assert.match(await area.locator('[data-favorites]').textContent(), /森林过雨/);

        await go('/desk.html');
        await page.locator('.mix-fine > summary').click();
        assert.equal(await page.locator('[data-weather]').isChecked(), true);
        assert.equal(await page.locator('[data-weather-stage]').textContent(), stage2);
        await page.locator('[data-weather]').evaluate(el => el.click());
        assert.equal(await page.locator('[data-weather-bar]').isHidden(), true);

        await page.locator('[data-favorites] button', {hasText: '森林过雨'}).evaluate(el => el.click());
        assert.equal(await page.locator('[data-weather]').isChecked(), true);
        await page.locator('.ambient-timer-pill[data-timer="900"]').evaluate(el => el.click());
        assert.equal(await page.evaluate(() => localStorage.getItem('lanmao_ambient_vol_v1') || '40'), '40');
        await page.evaluate(() => window.__lanmaoAmbientHost.pause());
    });

    for (const unavailable of [false, true]) {
        await scenario(unavailable ? 'study saves when helper assets fail' : 'new study account without a plan', 360, async (page, open) => {
            if (unavailable) await page.route('**/study/helper.mjs*', route => route.abort());
            await open('/study/');
            await page.waitForFunction(() => !document.querySelector('#study-fields').disabled);
            if (unavailable) await page.locator('#study-helper-unavailable').waitFor();
            else await page.locator('#card-manager').waitFor();
            const before = page.url();
            await page.locator('#study-goal').fill('读完第三章');
            await page.locator('#study-review').fill('闭卷复述一个要点');
            await page.locator('#study-form button[type="submit"]').click();
            await page.waitForFunction(() => document.getElementById('study-status').textContent.includes('已保存'));
            assert.equal(page.url(), before);
            await page.reload();
            await page.waitForFunction(() => !document.querySelector('#study-fields').disabled);
            assert.equal(await page.locator('#study-goal').inputValue(), '读完第三章');
            assert.equal(await page.locator('#study-review').inputValue(), '闭卷复述一个要点');
            if (unavailable) return;
            await page.locator('#study-helper summary').first().click();
            await page.locator('#helper-form button').first().click();
            await page.waitForFunction(() => document.querySelector('#helper-steps').children.length >= 3);
            assert.equal(await page.locator('#helper-start').isVisible(), true);
            const other = await page.context().newPage();
            await other.goto(origin + '/desk.html');
            await other.evaluate(() => localStorage.removeItem('lanmao_study_schedule:00000000-0000-4000-8000-000000000001'));
            await page.waitForFunction(() => document.querySelector('#helper-start').hidden, undefined, {polling: 50});
            assert.equal(await page.locator('#helper-steps li').count(), 0);
        });
    }

    await scenario('narrow shelf controls, filtering and keyboard navigation', 320, async (page,open)=>{
        await open('/reader.html');
        await page.waitForFunction(()=>document.body.hasAttribute('data-reader-ready') && window.fixture.stores.includes('books_meta'));
        const search = page.locator('#shelf-search-input');
        await search.fill('小王子');
        await page.waitForFunction(()=>document.querySelectorAll('#shelf-books-grid .book-card-item:not([hidden])').length===1);
        const match = page.locator('#shelf-books-grid .book-card-item:not([hidden])');
        const originalCard = await match.elementHandle();
        await page.locator('#shelf-sort-select').selectOption('title');
        assert.equal(await match.count(), 1);
        assert.ok(await match.evaluate((card, original) => card === original, originalCard), '排序后应复用原卡片并保留筛选');
        await originalCard.dispose();
        for (const width of [280,320,360,412,640,641,768,820]) {
            await page.setViewportSize({width,height:690});
            await settleLayout(page);
            const clipped = await page.evaluate(()=>{
                const controls = [...document.querySelectorAll('.shelf-controls-group button, .shelf-controls-group select, .shelf-search-input')];
                return controls.filter(el=>{
                    const r = el.getBoundingClientRect();
                    return r.left < -1 || r.right > window.innerWidth + 1 || r.height < 43.9 || r.width < 43.9;
                }).map(el=>el.id);
            });
            assert.deepEqual(clipped, [], 'buttons at '+width);
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
        }
        const active = page.locator('#shelf-view-switcher [aria-checked=true]');
        await active.focus();
        for(const [key,mode] of [['ArrowRight','list'],['End','shelf'],['ArrowRight','grid'],['ArrowLeft','shelf'],['Home','grid']]) {
            await page.keyboard.press(key);
            assert.equal(await active.getAttribute('data-mode'),mode);
            assert.ok(await active.evaluate(el=>el.tabIndex === 0 && el===document.activeElement));
            assert.equal(await page.locator('#shelf-books-grid .book-card-item:visible').count(), 1);
        }
        await page.locator('#shelf-search-clear').click();
        assert.equal(await page.locator('#shelf-books-grid .book-card-item:visible').count(), 3);
    });

    await scenario('reader restores latest highlights and reports skipped content', 320, async (page, open) => {
        const suffix = ':account:00000000-0000-4000-8000-000000000001';
        const key = 'lanmao_reader_highlights_v1' + suffix;
        const settings = 'lanmao_reader_settings_v1' + suffix;
        await open('/reader.html');
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready') && window.fixture.stores.includes('books_meta'));
        const other = await page.context().newPage();
        await other.goto(origin + '/reader.html');
        await other.evaluate(k => {
            localStorage.setItem(k, JSON.stringify({
                remote:[{id:'other', exact:'另一个标签页'}],
                prince:[{id:'original', exact:'本机已有的划线',chapterIndex:0}],
            }));
        }, key);
        const payload = {
            app:'lanmao-reader-backup', version:2,
            customBooks:[{id:'not-pdf',format:'pdf',title:'错误的文件',pdfDataBase64:Buffer.from('bad document').toString('base64')}],
            highlights:{prince:[{id:'original',exact:'备份中的旧记录'}, ...Array.from({length:500}, (_,i) =>
                ({id:'h'+i,exact:'第'+i+'条',chapterIndex:0}))]},
            settings:{fontSize:500,theme:'dark',volumeKeyEnabled:true,soundEnabled:false},
        };
        page.once('dialog', dialog => dialog.accept());
        await page.setInputFiles('#shelf-backup-file-input', {
            name:'restore.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payload)),
        });
        const panel = page.locator('#shelf-backup-report');
        await panel.waitFor();
        assert.match(await panel.innerText(), /1 本未能保存/);
        assert.match(await panel.innerText(), /另有 1 条未导入/);
        assert.match(await panel.innerText(), /排版设置无效/);
        assert.doesNotMatch(await panel.innerText(), /阅读记录已合并/);
        const snapshot = await page.evaluate(({key,settings}) => {
            const map = JSON.parse(localStorage.getItem(key));
            const prefs = JSON.parse(localStorage.getItem(settings));
            return [map.prince.length,map.prince[0].exact,map.remote[0].id,prefs.theme,prefs.fontSize,prefs.volumeKeyEnabled,prefs.soundEnabled];
        }, {key,settings});
        assert.deepEqual(snapshot, [500,'本机已有的划线','other','dark',18,false,true]);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
        assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
        await panel.locator('button').click();
        assert.equal(await panel.isVisible(), false);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'shelf-btn-storage-guard');
        await page.reload();
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready'));
        const hasFakePdf = await page.evaluate(async suffix => {
            const {createReaderBookDb} = await import('/lib/reader-book-db.mjs');
            const db = createReaderBookDb({dbName:'lanmao_reader_db_v1'+suffix});
            return (await db.listBookMeta()).some(book => book.id === 'not-pdf');
        },suffix);
        assert.equal(hasFakePdf, false);
    });

    await scenario('new reader highlights survive concurrent tabs and deletion', 390, async(page, open)=>{
        const key = 'lanmao_reader_highlights_v1:account:00000000-0000-4000-8000-000000000001';
        await prepareSlowBook(page, open, 'slide');
        await open('/reader.html?book=slow');
        const other = await page.context().newPage();
        await other.goto(origin+'/reader.html?book=slow');
        for(const tab of [page,other]) {
            // 新开标签页后原标签退入后台，rAF 可能被节流；显式使用定时轮询避免假超时。
            await tab.waitForFunction(()=>document.querySelector('#reader-content p')?.textContent, undefined, {polling: 50});
        }
        const add = (tab,index) => tab.evaluate(index=>{
            const p=document.querySelectorAll('#reader-content p')[index];
            const range=document.createRange();
            range.selectNodeContents(p);
            const selection=window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            document.querySelector('#reader-highlight-fab').click();
        },index);
        await Promise.all([add(page,1),add(other,2)]);
        await page.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).slow.length===3,key,{polling: 50});
        await other.waitForFunction(()=>document.querySelectorAll('#reader-content mark.reader-highlight').length>=2, undefined, {polling: 50});
        await page.locator('#tab-btn-highlights').evaluate(el=>el.click());
        await page.locator('#reader-highlights-list [aria-label="删除划线"]').first().evaluate(el=>el.click());
        await page.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).slow.length===2,key,{polling: 50});
        await other.waitForFunction(()=>document.querySelectorAll('#reader-content mark.reader-highlight').length===1, undefined, {polling: 50});
        const kept=await other.evaluate(k=>JSON.parse(localStorage.getItem(k)).slow.map(h=>h.id),key);
        assert.ok(kept.includes('anchor'));
    });

    await scenario('concurrent reader restores keep both annotations', 390, async (page, open) => {
        await open('/reader.html');
        const other = await page.context().newPage();
        await other.goto(origin + '/reader.html');
        const errors = [];
        other.on('pageerror', e => errors.push(e.message));
        async function restore(tab, id) {
            await tab.waitForFunction(() => document.body.hasAttribute('data-reader-ready') && window.fixture.stores.includes('books_meta'), undefined, {polling: 50});
            const data = {app:'lanmao-reader-backup',version:2,customBooks:[],highlights:{prince:[{id,exact:'一段文字'+id,chapterIndex:0}]}};
            tab.once('dialog',dialog=>dialog.accept());
            await tab.setInputFiles('#shelf-backup-file-input', {
                name:'restore.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data)),
            });
            // 仅恢复划线的备份不包含阅读进度，等待本标签的划线落盘，再核对两份导出。
            await tab.waitForFunction(id => {
                const key = 'lanmao_reader_highlights_v1:account:00000000-0000-4000-8000-000000000001';
                return JSON.parse(localStorage.getItem(key) || '{}').prince?.some(mark => mark.id === id);
            }, id, {polling: 50});
        }
        await Promise.all([restore(page,'first'), restore(other,'second')]);
        for (const tab of [page, other]) {
            const [download] = await Promise.all([
                tab.waitForEvent('download'),
                tab.locator('#shelf-btn-export-backup').evaluate(el=>el.click()),
            ]);
            const chunks = [];
            for await (const chunk of await download.createReadStream()) chunks.push(chunk);
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            assert.deepEqual(data.highlights.prince.map(h => h.id).sort(), ['first','second']);
        }
        assert.deepEqual(errors, []);
    });

    await scenario('recover intact rows without overwriting corrupt reader records', 360, async (page, open) => {
        const suffix = ':account:00000000-0000-4000-8000-000000000001';
        const markKey = 'lanmao_reader_highlights_v1' + suffix;
        const bookmarkKey = 'lanmao_reader_bookmarks_v1' + suffix;
        const mixed = JSON.stringify({prince:[{id:'ok', exact:'保留有效划线',chapterIndex:0},null]});
        await open('/study/');
        await page.evaluate(({markKey, bookmarkKey, mixed}) => {
            localStorage.setItem(markKey, mixed);
            localStorage.setItem(bookmarkKey, '{broken');
            localStorage.setItem(markKey + '-other', '其他账号不要导出');
        },{markKey, bookmarkKey, mixed});
        await open('/reader.html');
        await page.waitForFunction(() => document.body.hasAttribute('data-reader-ready') && window.fixture.stores.includes('books_meta'));
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.locator('#shelf-btn-export-backup').evaluate(el=>el.click()),
        ]);
        const chunks = [];
        for await (const chunk of await download.createReadStream()) chunks.push(chunk);
        const text = Buffer.concat(chunks).toString('utf8');
        const data = JSON.parse(text);
        assert.equal(text.includes('其他账号不要导出'), false);
        assert.deepEqual(data.highlights.prince, [{id:'ok',exact:'保留有效划线',chapterIndex:0}]);
        assert.deepEqual(data.readerRecovery, [{type:'bookmarks',raw:'{broken'}, {type:'highlights',raw:mixed}]);
        await page.locator('#shelf-backup-report').waitFor();
        assert.match(await page.locator('#shelf-backup-report').innerText(), /2 项异常书架记录/);
        const payload = {app:'lanmao-reader-backup', version:2, customBooks:[],
            bookmarks:{prince:[{id:'new'}]}, highlights:{prince:[{id:'new',exact:'新增内容'}]}};
        page.once('dialog',dialog=>dialog.accept());
        await page.setInputFiles('#shelf-backup-file-input', {name:'safe.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payload))});
        await page.waitForFunction(()=>document.querySelector('#shelf-backup-report').innerText.includes('未能写入'));
        assert.deepEqual(await page.evaluate(keys => keys.map(k=>localStorage.getItem(k)),[markKey,bookmarkKey]),[mixed,'{broken']);
        await page.evaluate(keys=>keys.forEach(k=>localStorage.removeItem(k)),[markKey,bookmarkKey]);
        page.once('dialog',dialog=>dialog.accept());
        await page.setInputFiles('#shelf-backup-file-input', {name:'rescue.json',mimeType:'application/json',buffer:Buffer.from(text)});
        await page.waitForFunction(k=>JSON.parse(localStorage.getItem(k))?.prince?.length === 1,markKey);
        assert.equal(await page.evaluate(k=>localStorage.getItem(k),bookmarkKey),null);
        assert.equal(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).prince[0].exact,markKey),'保留有效划线');
    });

    await scenario('denied clipboard, reader highlight removal and keyboard close', 320, async (page, open) => {
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{
                async writeText(value) {
                    if (window.fixture.allowCopy) { window.fixture.copied = value; return; }
                    throw new Error('copy unavailable');
                },
            }});
            document.execCommand = () => { throw new Error('legacy copy unavailable'); };
        });
        await open('/desk.html');
        await page.locator('#contact-copy-qq-btn').evaluate(el=>el.click());
        await page.waitForFunction(()=>document.querySelector('#contact-qq-feedback').textContent.includes('手动复制'));
        assert.equal(await page.locator('#contact-copy-qq-btn .copy-label').innerText(),'重试');
        assert.equal(await page.locator('body > textarea').count(), 0);
        await page.evaluate(()=> { window.fixture.allowCopy = true; document.getElementById('contact-copy-qq-btn').click(); });
        await page.waitForFunction(()=>document.querySelector('#contact-copy-qq-btn').classList.contains('copied'));
        assert.equal(await page.evaluate(()=>window.fixture.copied), '3126477562');
        const key = 'lanmao_reader_highlights_v1:account:00000000-0000-4000-8000-000000000001';
        await page.evaluate(k=>localStorage.setItem(k, JSON.stringify({prince:[{id:'hand',exact:'手动复制的书摘',chapterIndex:0}]})), key);
        await open('/reader.html?book=prince');
        await page.waitForFunction(() => document.querySelector('#reader-content p')?.textContent);
        await page.locator('#tab-btn-highlights').evaluate(el=>el.click());
        const copy = page.locator('#reader-highlights-list [aria-label="复制书摘卡片"]').first();
        await copy.evaluate(el=>el.click());
        const dialog = page.locator('#reader-copy-dialog');
        await dialog.waitFor();
        const field = dialog.locator('textarea');
        assert.match(await field.inputValue(), /手动复制的书摘/);
        assert.ok(await field.evaluate(el=>el.selectionEnd === el.value.length && el.selectionStart === 0));
        assert.ok(await dialog.evaluate(el=>el.scrollWidth <= el.clientWidth));
        await page.keyboard.press('Escape');
        await page.waitForFunction(()=>document.querySelector('#reader-copy-dialog textarea').value === '');
        await page.evaluate(()=> { window.fixture.allowCopy = true; });
        await copy.evaluate(el=>el.click());
        await page.waitForFunction(()=>window.fixture.copied?.includes('手动复制的书摘'));
        assert.equal(await dialog.isVisible(),false);
        await page.locator('#reader-highlights-list [aria-label="删除划线"]').first().evaluate(el=>el.click());
        await page.waitForFunction(k=>!JSON.parse(localStorage.getItem(k)).prince?.length,key);
    });

    await scenario('one shared clock and one session on home', 390, async (page, open, go) => {
        await open('/desk.html');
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
            await go('/desk.html');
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
        await go('/desk.html');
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

    await scenario('smart scenario recommendation and per-book soundscape memory', 390, async (page, open) => {
        await open('/study/');
        await page.locator('[data-save-mix]:enabled').waitFor({state:'attached'});
        await page.locator('#ambient-mix [data-recommend="review"]').click();
        await page.waitForFunction(() => document.querySelector('#ambient-mix [data-recommend="review"]')?.getAttribute('aria-pressed') === 'true');
        await page.locator('#ambient-mix [data-recommend="read"]').click();
        await page.waitForFunction(() => document.querySelector('#ambient-mix [data-recommend="read"]')?.getAttribute('aria-pressed') === 'true');

        await open('/reader.html?book=prince');
        await page.waitForFunction(() => document.querySelector('#reader-content p')?.textContent);
        if (await page.locator('#reader-topbar.menu-hidden').count()) await page.locator('#zone-menu').click();
        await page.click('#reader-toggle-noise');
        await page.selectOption('#reader-audio-select', 'campfire');
        await page.click('#reader-audio-close');

        await open('/reader.html?book=solitude');
        await page.waitForFunction(() => document.querySelector('#reader-content p')?.textContent);
        if (await page.locator('#reader-topbar.menu-hidden').count()) await page.locator('#zone-menu').click();
        await page.click('#reader-toggle-noise');
        await page.selectOption('#reader-audio-select', 'waves');
        await page.click('#reader-audio-close');

        await open('/reader.html?book=prince');
        await page.waitForFunction(() => document.querySelector('#reader-content p')?.textContent);
        if (await page.locator('#reader-topbar.menu-hidden').count()) await page.locator('#zone-menu').click();
        await page.click('#reader-toggle-noise');
        assert.equal(await page.inputValue('#reader-audio-select'), 'campfire');
        await page.click('#reader-audio-book-clear');
        assert.equal(await page.isDisabled('#reader-audio-book-clear'), true);
    });

    await scenario('ambient visual canvas and spatial audio controls', 390, async (page, open) => {
        await open('/study/');
        const canvasCount = await page.locator('#ambient-mix [data-visual-canvas]').count();
        assert.equal(canvasCount, 1);
        await page.locator('#ambient-mix [data-spatial]').evaluate(el => el.click());
        await page.waitForFunction(() => !document.querySelector('#ambient-mix [data-spatial-panel]')?.hidden);
        await page.locator('#ambient-mix [data-spatial-track="0"] [data-pan]').evaluate(el => {
            el.value = '-75';
            el.dispatchEvent(new Event('input', {bubbles: true}));
        });
        assert.match(await page.locator('#ambient-mix [data-spatial-track="0"] [data-pan-label]').textContent(), /偏左 75%/);
        await page.locator('#ambient-mix [data-spatial-reset]').evaluate(el => el.click());
    });

    await scenario('shelf first-row progress stays above fixed bar before and after reading', 390, async (page, open) => {
        await page.setViewportSize({width: 390, height: 844});
        await open('/reader.html');
        const firstCardSelector = '#shelf-books-grid .book-card-item[data-book]';
        await page.locator('body[data-reader-ready] ' + firstCardSelector + ' .card-progress-pill span').first().waitFor();
        await settleLayout(page);
        const measureCard = () => page.locator(firstCardSelector).first().evaluate(card => {
            const span = card.querySelector('.card-progress-pill span');
            const sr = span.getBoundingClientRect();
            const hr = document.querySelector('.shelf-header').getBoundingClientRect();
            const hit = document.elementFromPoint((sr.left + sr.right) / 2, (sr.top + sr.bottom) / 2);
            return {
                scroll: document.querySelector('#view-bookshelf').scrollTop,
                bottom: sr.bottom,
                barTop: hr.top,
                onCard: card.contains(hit),
                status: span.innerText.trim(),
            };
        });
        const initial = await measureCard();
        assert.equal(initial.scroll, 0);
        assert.ok(initial.bottom <= initial.barTop && initial.onCard, JSON.stringify(initial));

        await page.locator(firstCardSelector).first().tap();
        await page.waitForFunction(() => document.querySelector('#view-bookshelf').hidden && document.querySelector('#reader-content')?.textContent.trim().length > 0);
        await page.touchscreen.tap(195, 422);
        await page.locator('#reader-topbar:not(.menu-hidden) #btn-back-to-shelf').tap();
        await page.locator('body[data-reader-ready] ' + firstCardSelector + ' .card-progress-pill span').first().waitFor();
        await settleLayout(page);
        const returned = await measureCard();
        assert.ok(returned.bottom <= returned.barTop && returned.onCard, JSON.stringify(returned));
        assert.match(returned.status, /已开始阅读|已读 \d+%/);
    });

    await scenario('home hero states support sample entry, collapsed focus, and due review', 390, async (page, open) => {
        await page.setViewportSize({width: 390, height: 844});
        await open('/desk.html');
        await page.locator('.home-primary-action [data-action-name]').filter({hasText: /^开始试读$/}).waitFor();
        await settleLayout(page);

        // 1. 无阅读进度时，启动并收起计时面板应保持「继续专注 / 打开书架」
        await page.waitForFunction(() => window.__lanmaoFocusHost);
        await page.locator('#pomodoro-toggle').tap();
        await page.locator('#pomodoro-start').tap();
        await page.waitForFunction(() => window.__lanmaoFocusHost.getSnapshot().state.isRunning);
        await page.locator('#pomodoro-close').tap();
        await page.locator('#pomodoro-panel').waitFor({state: 'hidden'});
        assert.deepEqual(await page.locator('#home .hero-cta [data-action-name]').allInnerTexts(), ['继续专注', '打开书架']);
        await page.locator('#pomodoro-toggle').tap();
        await page.locator('#pomodoro-reset').tap();
        await page.locator('#pomodoro-close').tap();

        // 2. 点击「开始试读」直达试读弹窗（会写入 prince 阅读进度）
        await page.locator('.home-primary-action').tap();
        await page.waitForFunction(() => [document, ...[...document.querySelectorAll('iframe')].map(f => f.contentDocument)]
            .some(d => d?.querySelector('dialog.review-editor[open]')));

        // 3. 有阅读进度后回到首页，收起计时应保持「继续专注 / 继续阅读」，到期复习显示「复习 1 题 / 继续阅读」
        await open('/desk.html');
        await page.waitForFunction(() => window.__lanmaoFocusHost);
        await page.locator('#pomodoro-toggle').tap();
        await page.locator('#pomodoro-start').tap();
        await page.waitForFunction(() => window.__lanmaoFocusHost.getSnapshot().state.isRunning);
        await page.locator('#pomodoro-close').tap();
        await page.locator('#pomodoro-panel').waitFor({state: 'hidden'});
        assert.deepEqual(await page.locator('#home .hero-cta [data-action-name]').allInnerTexts(), ['继续专注', '继续阅读']);
        await page.locator('#pomodoro-toggle').tap();
        await page.locator('#pomodoro-reset').tap();
        await page.locator('#pomodoro-close').tap();

        await page.evaluate(() => {
            const uid = '00000000-0000-4000-8000-000000000001';
            localStorage.setItem('lanmao_reader_progress_v1:account:' + uid, JSON.stringify({bookId: 'flow', page: 2, hasRead: true}));
            localStorage.setItem('lanmao_review_card:' + uid + ':r2', JSON.stringify({quote: '测试句', question: '测试问', due: '2000-01-01'}));
            window.dispatchEvent(new Event('lanmao-cards-changed'));
        });
        assert.deepEqual(await page.locator('#home .hero-cta [data-action-name]').allInnerTexts(), ['复习 1 题', '继续阅读']);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    });

    await scenario('guest login has no home loop, switches panels, and scrolls on short viewports', 390, async page => {
        await page.route('**/lib/vendor/supabase-js-2.39.0.mjs*', route => route.fulfill({
            contentType: 'application/javascript',
            body: `export function createClient(){return {auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};}`
        }));
        await page.setViewportSize({width: 390, height: 844});
        const res = await page.goto(origin + '/login.html');
        assert.equal(res.status(), 200);
        await page.locator('#login-panel').waitFor();
        assert.equal(await page.locator('a[href*="index.html"], #login-intro .memo-topbar :is(a,button,input,[tabindex])').count(), 0);
        await page.locator('#go-register').tap();
        await page.locator('#register-panel').waitFor({state: 'visible'});
        await page.locator('#back-to-login').tap();
        await page.locator('#login-panel').waitFor({state: 'visible'});
        await page.locator('#go-forgot').tap();
        await page.locator('#forgot-panel').waitFor({state: 'visible'});
        await page.locator('#forgot-back').tap();
        await page.locator('#login-panel').waitFor({state: 'visible'});

        await page.setViewportSize({width: 360, height: 409});
        await page.evaluate(() => {
            document.querySelector('#login-status').textContent = '这是一条用于验证短屏滚动与长提示换行的测试消息。'.repeat(4);
        });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.locator('#login-button').scrollIntoViewIfNeeded();
        const btnHit = await page.locator('#login-button').evaluate(el => {
            const r = el.getBoundingClientRect();
            return r.height >= 44 && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
        assert.equal(btnHit, true);
    });

    await scenario('study focus controls fit 320px narrow screen and keep one running clock', 320, async (page, open) => {
        await page.setViewportSize({width: 320, height: 568});
        await open('/study/');
        await page.locator('#focus-main-start').waitFor();
        await settleLayout(page);
        const layout = await page.evaluate(() => {
            const dockTop = document.querySelector('.mobile-dock').getBoundingClientRect().top;
            const btns = [...document.querySelectorAll('#focus .focus-controls button')];
            return {
                overflow: document.documentElement.scrollWidth - innerWidth,
                count: btns.length,
                visible: btns.every(el => {
                    const r = el.getBoundingClientRect();
                    return r.width >= 44 && r.height >= 44 && r.bottom <= dockTop && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                }),
            };
        });
        assert.deepEqual(layout, {overflow: 0, count: 5, visible: true});
        await page.locator('#focus-main-start').tap();
        await page.waitForFunction(() => document.querySelector('#focus-start-label').textContent === '暂停' && document.querySelector('#focus-main-timer').textContent !== '25:00');
        await page.locator('#focus-main-start').tap();
        await page.waitForFunction(() => document.querySelector('#focus-start-label').textContent === '继续' && document.querySelector('#focus-main-status').textContent === '已暂停');
        assert.equal(await page.evaluate(() => window.fixture.timerStarts), 1);
    });

    await scenario('account page toggles email mask and preserves 44px controls in dark mode', 360, async (page, open) => {
        await page.emulateMedia({colorScheme: 'dark', reducedMotion: 'reduce'});
        await page.setViewportSize({width: 360, height: 665});
        await page.route('**/lib/vendor/supabase-js-2.39.0.mjs*', route => route.fulfill({
            contentType: 'application/javascript',
            body: `const user={id:'00000000-0000-4000-8000-000000000001',email:'member@example.invalid'};export function createClient(){return {auth:{getSession:async()=>({data:{session:{user}}}),getUser:async()=>({data:{user}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};}`
        }));
        await open('/account.html');
        await page.locator('#account-actions:not([hidden]) #account-reset-password').waitFor();
        await settleLayout(page);
        assert.equal(await page.locator('#account-email').innerText(), 'me***r@example.invalid');
        await page.locator('#account-toggle-mask').tap();
        assert.equal(await page.locator('#account-email').innerText(), 'member@example.invalid');
        const check = await page.evaluate(() => {
            const overflow = document.documentElement.scrollWidth - innerWidth;
            const btns = ['#account-toggle-mask', '#account-reset-password', '#account-signout-all'].map(sel => {
                const el = document.querySelector(sel);
                el.scrollIntoView({block: 'center'});
                const r = el.getBoundingClientRect();
                return r.width >= 43.9 && r.height >= 43.9 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            });
            return {overflow, ok: btns.every(Boolean)};
        });
        assert.deepEqual(check, {overflow: 0, ok: true});
    });

    await scenario('profile page toggles avatar presets and dirty badge in dark mode', 360, async (page, open) => {
        await page.emulateMedia({colorScheme: 'dark', reducedMotion: 'reduce'});
        await page.setViewportSize({width: 360, height: 665});
        await open('/profile.html');
        await page.locator('#avatar-presets .avatar-preset').first().waitFor();
        await settleLayout(page);
        assert.equal(await page.locator('#avatar-dirty-badge').isHidden(), true);
        const second = page.locator('#avatar-presets .avatar-preset').nth(1);
        await second.tap();
        assert.equal(await second.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#avatar-dirty-badge').isVisible(), true);
        const check = await page.evaluate(() => {
            const overflow = document.documentElement.scrollWidth - innerWidth;
            const btns = ['#avatar-presets .avatar-preset', '#avatar-colors .avatar-color', '#save-avatar', '#reset-avatar'].map(sel => {
                const el = document.querySelector(sel);
                el.scrollIntoView({block: 'center'});
                const r = el.getBoundingClientRect();
                return r.width >= 43.9 && r.height >= 43.9 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            });
            return {overflow, ok: btns.every(Boolean)};
        });
        assert.deepEqual(check, {overflow: 0, ok: true});
    });

    await scenario('memo page shows passphrase unlock and preserves 44px controls in dark mode', 360, async (page, open) => {
        await page.emulateMedia({colorScheme: 'dark', reducedMotion: 'reduce'});
        await page.setViewportSize({width: 360, height: 665});
        await page.route('**/memo-config.js*', route => route.fulfill({
            contentType: 'application/javascript',
            body: 'window.LANMAO_MEMO_CONFIG={url:"https://fixture.supabase.co",anonKey:"' + 'x'.repeat(24) + '",ownerUid:"00000000-0000-4000-8000-000000000001"}',
        }));
        await open('/memo.html');
        await page.locator('#passphrase-panel:not([hidden]) #unlock-button').waitFor();
        await settleLayout(page);
        const check = await page.evaluate(() => {
            const overflow = document.documentElement.scrollWidth - innerWidth;
            const btns = ['#memo-passphrase', '#unlock-button'].map(sel => {
                const el = document.querySelector(sel);
                el.scrollIntoView({block: 'center'});
                const r = el.getBoundingClientRect();
                return r.width >= 43.9 && r.height >= 43.9 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            });
            return {overflow, ok: document.body.classList.contains('memo-page') && btns.every(Boolean)};
        });
        assert.deepEqual(check, {overflow: 0, ok: true});
    });

    await scenario('tools page filters categories, clears search and resets empty state in dark mode', 360, async (page, open) => {
        await page.emulateMedia({colorScheme: 'dark', reducedMotion: 'reduce'});
        await page.setViewportSize({width: 360, height: 665});
        await open('/tools/');
        await page.locator('#tools-search').waitFor();
        await settleLayout(page);
        await page.locator('.filter-btn[data-filter="translate"]').tap();
        assert.equal(await page.locator('.tool-card:not(.hidden)').count(), 4);
        await page.locator('#tools-search').fill('no-such-tool-xyz');
        await page.locator('#tools-empty').waitFor({state: 'visible'});
        const resetCheck = await page.evaluate(() => {
            const el = document.querySelector('#tools-empty-reset');
            el.scrollIntoView({block: 'center'});
            const r = el.getBoundingClientRect();
            return r.width >= 43.9 && r.height >= 43.9 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
        assert.equal(resetCheck, true);
        await page.locator('#tools-empty-reset').tap();
        assert.equal(await page.locator('.tool-card:not(.hidden)').count(), 15);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    });

    await scenario('fallback 404 and offline pages keep readable centered cards and 44px home CTA in dark mode', 360, async page => {
        await page.emulateMedia({colorScheme: 'dark', reducedMotion: 'reduce'});
        await page.setViewportSize({width: 360, height: 665});
        for (const route of ['/404.html', '/offline.html']) {
            await page.goto(origin + route, {waitUntil: 'load'});
            await settleLayout(page);
            const check = await page.evaluate(() => {
                const overflow = document.documentElement.scrollWidth - innerWidth;
                const el = document.querySelector('a[href="/"]');
                el.scrollIntoView({block: 'center'});
                const r = el.getBoundingClientRect();
                return {
                    overflow,
                    hasClass: document.body.classList.contains('fallback-page'),
                    ok: r.width >= 43.9 && r.height >= 43.9 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
                };
            });
            assert.deepEqual(check, {overflow: 0, hasClass: true, ok: true});
        }
    });

    for (const name of Object.values(required)) {
        assert.ok(passed.has(name), '必测浏览器场景未完成 ' + name);
    }
    assert.ok(passed.size >= 60, '浏览器全套至少应完成 60 个独立场景，实际完成 ' + passed.size);
    console.log('PASS browser scenarios', passed.size, 'required', Object.keys(required).join(' '));
} finally {
    try { await browser?.close(); } finally { server.kill(); }
}
