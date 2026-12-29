import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// 生产站点的正式域名只在这里登记一次。
// _worker.js 的 ALLOWED_ORIGINS 与 lib/supabase-client.js 的 PROXY_ORIGIN 必须与它一致：
// 前者决定 worker 放行哪个 Origin，后者决定客户端“本站是否带 worker 代理”。
// 两处只要漏改一处，换绑域名后国内线路的断连重试就会静默失效——不报错，只是不再走代理。
// 换域名时三处一起改，本测试负责拦住漏改。
export const PRODUCTION_ORIGIN = 'https://lanmaospace-app.pages.dev';

function read(relPath) {
    return readFileSync(join(root, relPath), 'utf8');
}

test('生产站点 origin 在 _worker.js 与 lib/supabase-client.js 两处保持一致', () => {
    const worker = read('_worker.js');
    const client = read('lib/supabase-client.js');

    assert.ok(
        worker.includes(`"${PRODUCTION_ORIGIN}"`),
        '_worker.js 的 ALLOWED_ORIGINS 与登记的生产 origin 不一致：换域名时两处必须一起改',
    );
    assert.ok(
        client.includes(`"${PRODUCTION_ORIGIN}"`),
        'lib/supabase-client.js 的 PROXY_ORIGIN 与登记的生产 origin 不一致：换域名时两处必须一起改',
    );
});

test('生产 origin 只以 https 声明，且不带尾斜杠', () => {
    assert.match(PRODUCTION_ORIGIN, /^https:\/\/[a-z0-9.-]+$/i, '生产 origin 必须是 https 且不带路径或尾斜杠');
    const worker = read('_worker.js');
    assert.doesNotMatch(worker, /http:\/\/lanmaospace-app\.pages\.dev/, '_worker.js 不应出现 http 形式的生产域名');
});

test('_routes.json 放行客户端会调用的代理路径', () => {
    const routes = JSON.parse(read('_routes.json'));
    assert.ok(Array.isArray(routes.include), '_routes.json 的 include 必须是数组');
    assert.ok(
        routes.include.includes('/sbproxy/*'),
        '_routes.json 必须放行 /sbproxy/*，否则 lib/supabase-client.js 的断连重试会直接 404',
    );
    const worker = read('_worker.js');
    const redirects = read('_redirects');
    for (const route of ['/lanmaospace.apk', '/lanmaospace.apk.sha256', '/lanmaospace-release.json']) {
        assert.ok(routes.include.includes(route), `_routes.json 必须放行 ${route}，否则安装包直链会退回静态资源`);
        assert.ok(worker.includes(route), `_worker.js 必须处理 ${route}`);
        assert.ok(redirects.includes(`${route} https://github.com/lanmaozdwyl/lanmaospace/releases/latest/download/${route.slice(1)} 302`), `_redirects 必须包含 ${route} 兜底跳转`);
    }
});

test('config/version.json 与 package.json 版本日期保持一致且符合安卓更新校验格式', () => {
    const versionCfg = JSON.parse(read('config/version.json'));
    const pkg = JSON.parse(read('package.json'));
    assert.match(versionCfg.webVersion, /^[0-9]{4}-[0-9]{2}-[0-9]{2}(\.[0-9]{1,9})?$/, 'webVersion 格式必须符合 AppUpdatePolicy 校验');
    const webDate = versionCfg.webVersion.slice(0, 10).replaceAll('-', '.');
    assert.equal(pkg.version, webDate, 'package.json version 应与 config/version.json 的 webVersion 日期一致');
});
