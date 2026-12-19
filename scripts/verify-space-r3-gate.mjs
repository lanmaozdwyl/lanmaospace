// 第三轮全站深浅色首屏与发版前缓存门禁检查。用法见 docs/ui/r3-visual-gate.md。
import {strict as assert} from 'node:assert';
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const pages = [
    {name: 'home', path: '/desk.html', file: 'desk.html', ready: '.home-primary-action [data-action-name]', primary: '.home-primary-action', guest: false},
    {name: 'shelf', path: '/reader.html', file: 'reader.html', ready: 'body[data-reader-ready] #shelf-books-grid .book-card-item[data-book]', primary: '#shelf-books-grid .book-card-item[data-book]', guest: false},
    {name: 'study', path: '/study/', file: 'study/index.html', ready: '#focus-main-start', primary: '#focus-main-start', guest: false},
    {name: 'login', path: '/login.html', file: 'login.html', ready: '#login-form button[type=submit]', primary: '#login-form button[type=submit]', guest: true},
    {name: 'account', path: '/account.html', file: 'account.html', ready: '#account-actions:not([hidden]) #account-reset-password', primary: '#account-reset-password', guest: false},
    {name: 'profile', path: '/profile.html', file: 'profile.html', ready: '#avatar-presets .avatar-preset', primary: '#save-avatar', guest: false},
    {name: 'space', path: '/space.html', file: 'space.html', ready: '#space-app:not([hidden]) #member-name', primary: '#space-save-btn', guest: false},
];

const viewports = [
    {width: 390, height: 844, colorScheme: 'light', touch: true},
    {width: 390, height: 844, colorScheme: 'dark', touch: true},
    {width: 1440, height: 900, colorScheme: 'light', touch: false},
];

function localPath(value) {
    if (!value || /^[\\/]{2}/.test(value) || (!isAbsolute(value) && /^[a-z][\w+.-]*:/i.test(value))) {
        throw Error('仅接受本机目录路径');
    }
    return resolve(value);
}

function createOutput(root, output) {
    if (existsSync(output)) throw Error('输出目录已存在，请指定全新目录');
    const repo = realpathSync.native(fileURLToPath(new URL('../', import.meta.url)));
    let parent = dirname(output);
    while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
    for (let dir = realpathSync.native(parent); ; dir = dirname(dir)) {
        if (dir === root || dir === repo || existsSync(join(dir, '.git'))) {
            throw Error('输出目录必须位于站点和仓库外');
        }
        if (dir === dirname(dir)) break;
    }
    mkdirSync(dirname(output), {recursive: true});
    mkdirSync(output, {mode: 0o700});
}

function auditCacheAndManifest(root) {
    const repo = realpathSync.native(fileURLToPath(new URL('../', import.meta.url)));
    const localManifest = join(root, 'config/assets.json');
    const repoManifest = join(repo, 'config/assets.json');
    const manifestPath = existsSync(localManifest) ? localManifest : repoManifest;
    const versionPath = join(root, 'config/version.json');
    assert.ok(existsSync(manifestPath), '缺少 config/assets.json');
    assert.ok(existsSync(versionPath), '缺少 config/version.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const version = JSON.parse(readFileSync(versionPath, 'utf8'));
    const listedFiles = new Set(manifest.files || []);
    const listedDirs = manifest.dirs || [];
    const excluded = manifest.excludeSuffixes || [];
    const isCovered = rel => !excluded.some(s => rel.endsWith(s))
        && (listedFiles.has(rel) || listedDirs.some(d => rel.startsWith(d + '/')));

    const htmlFiles = [];
    for (const f of listedFiles) if (f.endsWith('.html')) htmlFiles.push(f);
    for (const d of listedDirs) {
        const dp = join(root, d);
        if (!existsSync(dp)) continue;
        for (const entry of readdirSync(dp, {recursive: true})) {
            const rel = d + '/' + String(entry).replaceAll('\\', '/');
            if (rel.endsWith('.html')) htmlFiles.push(rel);
        }
    }

    const libUiRefs = [];
    const broken = [];
    for (const html of [...new Set(htmlFiles)].sort()) {
        const fullHtml = join(root, html);
        assert.ok(existsSync(fullHtml), '缺少声明的页面 ' + html);
        const text = readFileSync(fullHtml, 'utf8');
        for (const m of text.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']*lib\/ui\/[^"']+\.css(?:\?[^"']*)?)["']/gi)) {
            const rawHref = m[1];
            const clean = rawHref.split('?')[0].split('#')[0].replace(/^\/+/, '');
            const target = join(root, clean);
            if (!existsSync(target) || !isCovered(clean)) broken.push({html, rawHref, file: clean});
            libUiRefs.push({
                html,
                rawHref,
                file: clean,
                hasVersion: /\?v=[\w.-]+/.test(rawHref),
            });
        }
    }
    assert.deepEqual(broken, [], '存在缺失或未入白名单的 lib/ui 样式: ' + JSON.stringify(broken));
    const unversioned = libUiRefs.filter(r => !r.hasVersion);
    return {
        manifestSource: manifestPath === localManifest ? 'site' : 'repo',
        webVersion: version.webVersion,
        schemaVersion: version.schemaVersion,
        androidMinVersion: version.androidMinVersion,
        totalLibUiRefs: libUiRefs.length,
        unversionedCount: unversioned.length,
        unversioned,
        libUiRefs,
    };
}

const syntheticUser = {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'member@example.invalid',
};

function makeFakeSdk(guest) {
    return `
const user = ${JSON.stringify(syntheticUser)};
export function createClient() {
    const query = {
        select() { return this; }, eq() { return this; }, limit() { return this; },
        range() { return this; }, order() { return this; }, is() { return this; },
        maybeSingle: async () => ({data: null, error: null}),
        then(done) { done({data: [], count: 0, error: null}); }
    };
    return {
        auth: {
            async getSession() { return {data: {session: ${guest ? 'null' : '{user}'}}}; },
            async getUser() { return {data: {user: ${guest ? 'null' : 'user'}}}; },
            onAuthStateChange() { return {data: {subscription: {unsubscribe() {}}}}; }
        },
        from() { return query; },
        async rpc(name, params = {}) {
            if (name === 'ambient_track_quota') return {data: [{pending_deletions: 0}], error: null};
            if (name === 'member_spaces') {
                const targetId = params.p_id || user.id;
                return {data: [{
                    user_id: targetId,
                    display_name: targetId === user.id ? '本人测试空间' : '另一位测试成员',
                    bio: '热爱阅读与专注的测试成员空间。',
                    links: [{label: '蓝昴空间', url: 'https://lanmaospace-app.pages.dev/'}],
                    updated_at: '2026-12-15T00:00:00Z'
                }], error: null};
            }
            if (name === 'my_space_blocks') return {data: [], error: null};
            return {data: [], error: null};
        }
    };
}`;
}

function serverOrigin(server) {
    return new Promise((done, fail) => {
        let line = '';
        const timer = setTimeout(() => fail(Error('回环服务器启动超时')), 8000);
        const stop = err => { clearTimeout(timer); fail(err); };
        server.once('error', stop);
        server.once('exit', code => stop(Error('回环服务器退出 ' + code)));
        server.stdout.on('data', chunk => {
            line += chunk;
            const match = line.match(/port (\d+)\s/);
            if (match) { clearTimeout(timer); done('http://127.0.0.1:' + match[1]); }
        });
    });
}

async function isolate(context, target, guest, result) {
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (request.isNavigationRequest() && url.href !== target.href) {
            result.unexpectedNavigations.push(url.pathname);
            return route.abort();
        }
        if (url.origin !== target.origin || !['GET', 'HEAD'].includes(request.method())
            || url.pathname.startsWith('/sbproxy')) return route.abort();
        if (url.pathname === '/memo-config.js') return route.fulfill({
            contentType: 'application/javascript',
            body: 'window.LANMAO_MEMO_CONFIG={url:"https://fixture.supabase.co.invalid",anonKey:"x".repeat(24)}',
        });
        if (url.pathname === '/lib/vendor/supabase-js-2.39.0.mjs') {
            return route.fulfill({contentType: 'application/javascript', body: makeFakeSdk(guest)});
        }
        return route.continue();
    });
}

async function runScenario(browser, origin, output, spec, vp) {
    const image = `${spec.name}-${vp.width}x${vp.height}-${vp.colorScheme}.png`;
    const result = {
        name: spec.name,
        path: spec.path,
        width: vp.width,
        height: vp.height,
        colorScheme: vp.colorScheme,
        touch: vp.touch,
        guest: spec.guest,
        image,
        status: null,
        pageErrors: [],
        unexpectedNavigations: [],
        ok: false,
    };
    const target = new URL(spec.path, origin);
    const context = await browser.newContext({
        viewport: {width: vp.width, height: vp.height},
        deviceScaleFactor: 1,
        isMobile: vp.touch,
        hasTouch: vp.touch,
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        colorScheme: vp.colorScheme,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
    });
    try {
        await isolate(context, target, spec.guest, result);
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror', err => result.pageErrors.push(err.message));
        page.on('crash', () => result.pageErrors.push('页面崩溃'));
        page.on('framenavigated', frame => {
            if (frame === page.mainFrame() && frame.url() !== target.href) {
                result.unexpectedNavigations.push(frame.url());
            }
        });
        const response = await page.goto(target.href, {waitUntil: 'load'});
        result.status = response?.status();
        assert.equal(result.status, 200, '未打开目标页面 ' + spec.path);
        if (!spec.guest) {
            await page.waitForFunction(id => window.__lanmaoAuthedUserId === id, syntheticUser.id);
        }
        await page.locator(spec.ready).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));

        await page.screenshot({path: join(output, image), animations: 'disabled'});
        result.bytes = statSync(join(output, image)).size;
        assert.ok(result.bytes > 0, '截图为空 ' + image);

        const metrics = await page.evaluate(({primarySel, name, width, guest}) => {
            const doc = document.documentElement;
            const el = document.querySelector(primarySel);
            assert_like: {
                if (!el) break assert_like;
                el.scrollIntoView({block: 'center', inline: 'nearest'});
            }
            const rect = el ? el.getBoundingClientRect() : null;
            const hit = el && rect ? el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) : false;
            const extra = {};
            if (name === 'shelf' && width === 390) {
                const span = document.querySelector('#shelf-books-grid .book-card-item[data-book] .card-progress-pill span');
                const bar = document.querySelector('.shelf-header');
                const card = span?.closest('.book-card-item');
                const sr = span?.getBoundingClientRect();
                const hr = bar?.getBoundingClientRect();
                const sHit = sr ? document.elementFromPoint((sr.left + sr.right) / 2, (sr.top + sr.bottom) / 2) : null;
                extra.shelfProgressClear = Boolean(sr && hr && sr.bottom <= hr.top && card?.contains(sHit));
            }
            if (guest) {
                extra.homeLoopLinks = document.querySelectorAll('a[href*="index.html"]').length;
            }
            return {
                overflow: doc.scrollWidth - doc.clientWidth,
                clientWidth: doc.clientWidth,
                scrollWidth: doc.scrollWidth,
                fonts: document.fonts.status,
                controlSize: rect ? [rect.width, rect.height] : [0, 0],
                hit,
                extra,
            };
        }, {primarySel: spec.primary, name: spec.name, width: vp.width, guest: spec.guest});

        result.metrics = metrics;
        assert.ok(metrics.overflow <= 0, `${image} 横向溢出 ${metrics.overflow}`);
        assert.equal(metrics.fonts, 'loaded', `${image} 字体未就绪`);
        assert.ok(metrics.hit, `${image} 主控件未命中: ${spec.primary}`);
        if (vp.touch) {
            assert.ok(metrics.controlSize[0] >= 43.9 && metrics.controlSize[1] >= 43.9, `${image} 触控尺寸不足 44×44: ${metrics.controlSize}`);
        }
        if (spec.name === 'shelf' && vp.width === 390) {
            assert.equal(metrics.extra.shelfProgressClear, true, `${image} 书架首排进度被遮挡`);
        }
        if (spec.guest) {
            assert.equal(metrics.extra.homeLoopLinks, 0, `${image} 登录页存在回首页链接`);
        }
        assert.deepEqual(result.pageErrors, [], `${image} 页面脚本异常: ${result.pageErrors.join('; ')}`);
        assert.deepEqual(result.unexpectedNavigations, [], `${image} 发生意外导航: ${result.unexpectedNavigations.join(', ')}`);
        result.ok = true;
    } finally {
        await context.close();
    }
    return result;
}

const args = process.argv.slice(2);
const strictCache = args.includes('--strict-cache');
const positional = args.filter(a => a !== '--strict-cache');
if (positional.length < 2) {
    console.error('用法: node scripts/verify-space-r3-gate.mjs <站点根目录> <全新输出目录> [--strict-cache]');
    process.exit(2);
}

const root = realpathSync.native(localPath(positional[0]));
const output = localPath(positional[1]);
for (const p of pages) {
    if (!existsSync(join(root, p.file)) || !statSync(join(root, p.file)).isFile()) {
        console.error('缺少页面:', p.file);
        process.exit(1);
    }
}
createOutput(root, output);

const cacheAudit = auditCacheAndManifest(root);
const server = spawn(process.env.PYTHON || 'python3', ['-u', '-m', 'http.server', '0', '--bind', '127.0.0.1', '--directory', root], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
});
let browser;
const report = {
    timestamp: new Date().toISOString(),
    strictCache,
    cacheAudit,
    expected: pages.length * viewports.length,
    passed: 0,
    scenarios: [],
};

try {
    const origin = await serverOrigin(server);
    const entry = process.env.PLAYWRIGHT_MODULE ? pathToFileURL(localPath(process.env.PLAYWRIGHT_MODULE)).href : 'playwright';
    const {chromium} = await import(entry);
    browser = await chromium.launch({
        headless: true,
        args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
        executablePath: process.env.CHROME_BIN || undefined,
    });
    report.browserVersion = browser.version();
    for (const spec of pages) {
        for (const vp of viewports) {
            const row = await runScenario(browser, origin, output, spec, vp);
            report.scenarios.push(row);
            report.passed++;
            console.log(`PASS ${row.image}`);
        }
    }
    writeFileSync(join(output, 'results.json'), JSON.stringify(report, null, 2));
    console.log(`PASS ${report.passed}/${report.expected} gate checks (unversioned lib/ui refs: ${cacheAudit.unversionedCount})`);
    if (strictCache && cacheAudit.unversionedCount > 0) {
        console.error('STRICT CACHE FAIL: 存在未带 ?v= 版本参数的 lib/ui/*.css 引用:', cacheAudit.unversioned.map(x => `${x.html}->${x.rawHref}`).join(', '));
        process.exitCode = 1;
    }
} catch (error) {
    writeFileSync(join(output, 'results.json'), JSON.stringify({...report, error: error.message}, null, 2));
    console.error('GATE FAIL:', error.message);
    process.exitCode = 1;
} finally {
    try { await browser?.close(); } finally { server.kill(); }
}
