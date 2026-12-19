// 本机三页六个亮色首屏。环境和重跑方式见 docs/ui/visual-checks.md。
import {strict as assert} from 'node:assert';
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const pages = [
    {name: 'home', path: '/desk.html', file: 'desk.html'},
    {name: 'shelf', path: '/reader.html', file: 'reader.html'},
    {name: 'study', path: '/study/', file: 'study/index.html'},
];
const viewports = [
    {width: 390, height: 844, touch: true},
    {width: 1440, height: 900, touch: false},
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
    // 先检查实际父路径（含符号链接），再建目录，末级必须由本次运行独占创建。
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

const syntheticId = '00000000-0000-4000-8000-000000000001';
const fakeSdk = `
const user = {id: '${syntheticId}'};
export function createClient() {
    const query = {
        select() { return this; }, eq() { return this; }, limit() { return this; },
        range() { return this; }, order() { return this; }, is() { return this; },
        maybeSingle: async () => ({data: null}),
        then(done) { done({data: [], count: 0, error: null}); }
    };
    return {
        auth: {
            async getSession() { return {data: {session: {user}}}; },
            async getUser() { return {data: {user}}; },
            onAuthStateChange() { return {data: {subscription: {unsubscribe() {}}}}; }
        },
        from() { return query; },
        async rpc(name) {
            return {data: name === 'ambient_track_quota' ? [{pending_deletions: 0}] : []};
        }
    };
}`;

function serverOrigin(server) {
    return new Promise((done, fail) => {
        let line = '';
        const timer = setTimeout(() => fail(Error('回环服务器启动超时')), 8000);
        const stop = error => { clearTimeout(timer); fail(error); };
        server.once('error', stop);
        server.once('exit', code => stop(Error('回环服务器退出 ' + code)));
        server.stdout.on('data', chunk => {
            line += chunk;
            const match = line.match(/port (\d+)\s/);
            if (match) {
                clearTimeout(timer);
                done('http://127.0.0.1:' + match[1]);
            }
        });
    });
}

async function isolate(context, target, result) {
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
            return route.fulfill({contentType: 'application/javascript', body: fakeSdk});
        }
        return route.continue();
    });
}

async function readyControl(page, name) {
    if (name === 'home') {
        const link = page.locator('a.home-primary-action');
        await link.locator('[data-action-name]').filter({hasText: /^开始试读$/}).waitFor();
        assert.equal(await link.getAttribute('href'), '/reader.html?book=prince&chapter=0&sample=1');
        return link;
    }
    if (name === 'shelf') {
        const card = page.locator('body[data-reader-ready] #shelf-books-grid .book-card-item[role=button][data-book]')
            .filter({has: page.locator('.card-title:visible', {hasText: /\S/})}).first();
        await card.waitFor();
        return card;
    }
    await page.locator('#focus-main-status').filter({hasText: '准备开始'}).waitFor();
    const start = page.locator('button#focus-main-start');
    await start.getByText('开始', {exact: true}).waitFor();
    return start;
}

async function inspectScreen(control, result) {
    const screen = await control.evaluate(async element => {
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const doc = document.documentElement;
        const label = element.querySelector('[data-action-name], .card-title, #focus-start-label');
        const rect = element.getBoundingClientRect();
        const visible = node => {
            const box = node.getBoundingClientRect();
            return node.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})
                && node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        };
        return {
            label: label?.innerText.trim(), visible: visible(element) && !!label && visible(label),
            controlSize: [rect.width, rect.height], fonts: document.fonts.status,
            light: matchMedia('(prefers-color-scheme: light)').matches
                && doc.dataset.theme !== 'dark' && doc.dataset.readerTheme !== 'dark',
            touch: navigator.maxTouchPoints > 0, top: scrollX === 0 && scrollY === 0,
            clientWidth: doc.clientWidth, scrollWidth: doc.scrollWidth, height: innerHeight,
        };
    });
    result.screen = screen;
    assert.ok(screen.visible && screen.label, '首屏的主控件或文案不可见、被遮挡');
    assert.ok(await control.isEnabled(), '主控件被禁用');
    if (result.touch) assert.ok(screen.controlSize.every(side => side >= 44), '触控目标小于 44 × 44');
    assert.ok(screen.light && screen.top, '应为亮色首屏');
    assert.equal(screen.fonts, 'loaded');
    assert.equal(screen.touch, result.touch);
    assert.equal(screen.clientWidth, result.width, '文档宽度与视口不符');
    assert.equal(screen.height, result.height);
    assert.ok(screen.scrollWidth <= screen.clientWidth, '文档出现横向溢出');
}

// 截图后真实点按。试读入口和书卡只验命中，拦住随后的跳转，不打开正文。
async function activate(page, control, result) {
    if (result.name !== 'study') {
        await control.evaluate(element => {
            window.addEventListener('click', event => {
                window.__visualHit = event.isTrusted && element.contains(event.target);
                event.preventDefault();
                event.stopImmediatePropagation();
            }, {capture: true, once: true});
        });
    }
    if (result.touch) await control.tap();
    else await control.click();
    if (result.name === 'study') {
        await control.getByText('暂停', {exact: true}).waitFor();
        result.action = '开始 → 暂停';
    } else {
        assert.equal(await page.evaluate(() => window.__visualHit), true, '点按没有命中主控件');
        result.action = '点按命中，已阻止进入正文';
    }
}

async function capture(browser, origin, output, result) {
    const {width, height, touch, path, name} = result;
    const target = new URL(path, origin);
    const context = await browser.newContext({
        viewport: {width, height}, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch,
        locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light',
        reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    try {
        await isolate(context, target, result);
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => result.pageErrors.push(error.message));
        page.on('crash', () => result.pageErrors.push('页面崩溃'));
        page.on('framenavigated', frame => {
            if (frame === page.mainFrame() && frame.url() !== target.href) {
                result.unexpectedNavigations.push(frame.url());
            }
        });
        const response = await page.goto(target.href, {waitUntil: 'load'});
        result.status = response?.status();
        assert.equal(result.status, 200, '未打开目标页面 ' + path);
        await page.waitForFunction(id => window.__lanmaoAuthedUserId === id, syntheticId);
        result.syntheticSession = true;
        const control = await readyControl(page, name);
        await page.waitForFunction(async () => (await document.fonts.ready).status === 'loaded');
        await inspectScreen(control, result);
        assert.equal(page.url(), target.href);
        const png = await page.screenshot({type: 'png', animations: 'disabled', fullPage: false});
        assert.ok(png.length > 24 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', '无效 PNG');
        assert.equal(png.readUInt32BE(16), width);
        assert.equal(png.readUInt32BE(20), height);
        const file = name + '-' + width + 'x' + height + '.png';
        writeFileSync(join(output, file), png, {flag: 'wx'});
        result.image = file;
        result.bytes = png.length;
        await activate(page, control, result);
        assert.equal(page.url(), target.href);
    } finally {
        await context.close();
    }
    assert.deepEqual(result.unexpectedNavigations, [], '发生意外跳转');
    assert.deepEqual(result.pageErrors, [], '页面有未处理异常');
}

async function run(root, output, report) {
    for (const {file} of pages) {
        if (!statSync(join(root, file), {throwIfNoEntry: false})?.isFile()) throw Error('缺少页面 ' + file);
    }
    const entry = process.env.PLAYWRIGHT_MODULE;
    const {chromium} = await import(entry ? pathToFileURL(resolve(entry)).href : 'playwright');
    const server = spawn(process.env.PYTHON || 'python3', [
        '-I', '-u', '-m', 'http.server', '0', '--bind', '127.0.0.1', '--directory', root,
    ], {stdio: ['ignore', 'pipe', 'ignore']});
    let browser;
    try {
        const origin = await serverOrigin(server);
        browser = await chromium.launch({
            headless: true, executablePath: process.env.CHROME_BIN || undefined,
            // 页面含外部 preconnect，连同常规请求一起隔离。
            args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
        });
        report.browser = 'Chromium ' + browser.version();
        for (const {name, path} of pages) {
            for (const viewport of viewports) {
                const result = {name, path, ...viewport, pageErrors: [], unexpectedNavigations: [], ok: false};
                report.scenarios.push(result);
                try {
                    await capture(browser, origin, output, result);
                    result.ok = true;
                    report.passed++;
                    console.log('PASS', path, result.image);
                } catch (error) {
                    result.error = error.message;
                    console.error('FAIL', path, viewport.width, result.error, result.pageErrors, result.unexpectedNavigations);
                }
            }
        }
    } finally {
        try { await browser?.close(); } finally { server.kill(); }
    }
}

if (process.argv.length !== 4) throw Error('用法 node scripts/verify-space-visual.mjs <站点根目录> <全新输出目录>');
const root = realpathSync.native(localPath(process.argv[2]));
if (!statSync(root).isDirectory()) throw Error('站点必须是本机目录');
const output = localPath(process.argv[3]);
createOutput(root, output);
const report = {
    timestamp: new Date().toISOString(), colorScheme: 'light', timezone: 'Asia/Shanghai',
    dynamic: '日期、时间及每日内容可能变化，视觉差异请人工核对。',
    expected: 6, passed: 0, scenarios: [], ok: false,
};
try {
    await run(root, output, report);
    report.ok = report.passed === report.expected && report.scenarios.length === report.expected;
} catch (error) {
    report.error = error.message;
    console.error(error.message);
}
writeFileSync(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
console.log(report.ok ? 'PASS' : 'FAIL', report.passed + '/' + report.expected, output);
if (!report.ok) process.exitCode = 1;
