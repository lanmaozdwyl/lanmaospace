// sbproxy 代理边界测试：钉住"只转发数据与存储接口"这条决定。
// 上一版把 Supabase 路径原样透传，等于用本站域名开放了 /auth/v1 的密码撞库与
// 验证码爆破，而 Cloudflare 会替请求方掩掉源 IP，让上游的频率限制失效。
// 说明：转发请求体那行用的是 Workers 的流语义，Node 里构造流式 body 需要 duplex，
// 所以这里只驱动 GET/HEAD 与各个拒绝分支，写方法不在覆盖范围内。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = (await import('../_worker.js')).default;
const UPSTREAM = 'https://kyhhzaftsyakibdisiqj.supabase.co';
const SITE = 'https://lanmaospace-app.pages.dev';

let upstreamCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async request => {
    upstreamCalls.push({
        url: request.url,
        method: request.method,
        redirect: request.redirect,
        cookie: request.headers.get('cookie'),
        apikey: request.headers.get('apikey'),
        origin: request.headers.get('origin'),
    });
    return new Response('[]', { status: 200 });
};
test.after(() => { globalThis.fetch = realFetch; });

const assetsCalls = [];
const env = { ASSETS: { fetch: async request => { assetsCalls.push(request.url); return new Response('asset', { status: 200 }); } } };

function page(path, headers = {}) {
    return new Request(`${SITE}${path}`, { headers: { apikey: 'public-anon-key', ...headers } });
}

async function status(path, headers) {
    const response = await worker.fetch(page(path, headers), env);
    return response.status;
}

test('/sbproxy 之外的路径照常回静态资源，高级模式不能把网站挡住', async () => {
    const response = await worker.fetch(new Request(`${SITE}/reader`), env);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'asset');
    assert.ok(assetsCalls.some(url => url.endsWith('/reader')));
    assert.equal(upstreamCalls.length, 0);
});

test('数据与存储接口按原路径转发，Cookie 不往上带', async () => {
    upstreamCalls = [];
    const response = await worker.fetch(page('/sbproxy/rest/v1/messages?select=id&limit=10', { cookie: 'session=secret' }), env);
    assert.equal(response.status, 200);
    assert.deepEqual(upstreamCalls, [{
        url: `${UPSTREAM}/rest/v1/messages?select=id&limit=10`,
        method: 'GET',
        redirect: 'manual',
        cookie: null,
        apikey: 'public-anon-key',
        origin: null,
    }]);

    upstreamCalls = [];
    await worker.fetch(page('/sbproxy/storage/v1/object/public/avatars/u1/avatar'), env);
    assert.equal(upstreamCalls[0].url, `${UPSTREAM}/storage/v1/object/public/avatars/u1/avatar`);
});

test('鉴权与实时接口拒绝：撞库、验证码爆破、找回密码轰炸都从这里进来', async () => {
    upstreamCalls = [];
    for (const path of [
        '/sbproxy/auth/v1/token?grant_type=password',
        '/sbproxy/auth/v1/verify',
        '/sbproxy/auth/v1/recover',
        '/sbproxy/auth/v1/signup',
        '/sbproxy/realtime/v1/websocket',
    ]) assert.equal(await status(path), 403, path);
    assert.equal(upstreamCalls.length, 0);
});

test('路径前缀要精确匹配，裸 /sbproxy 不能落到上游根目录', async () => {
    upstreamCalls = [];
    assert.equal(await status('/sbproxy'), 403);
    assert.equal(await status('/sbproxy/rest/v1evil'), 403);
    // /sbproxyfoo 不是代理路径：上一版用 /^\/sbproxy/ 剥前缀会把它转成 /foo 送上去。
    assetsCalls.length = 0;
    assert.equal((await worker.fetch(page('/sbproxyfoo/rest/v1'), env)).status, 200);
    assert.ok(assetsCalls.some(url => url.endsWith('/sbproxyfoo/rest/v1')));
    assert.equal(upstreamCalls.length, 0);
});

test('不带 apikey 不转发；非本站 Origin 拒绝', async () => {
    upstreamCalls = [];
    assert.equal((await worker.fetch(new Request(`${SITE}/sbproxy/rest/v1/messages`), env)).status, 403);
    assert.equal(await status('/sbproxy/rest/v1/messages', { origin: 'https://evil.example' }), 403);
    assert.equal(upstreamCalls.length, 0);
    assert.equal(await status('/sbproxy/rest/v1/messages', { origin: SITE }), 200);
});

test('_worker.js 与 _routes.json 必须进 dist，且不能再拷贝 functions 目录', async () => {
    const manifest = JSON.parse(readFileSync(new URL('../config/assets.json', import.meta.url), 'utf8'));
    const files = new Set(manifest.files || []);
    assert.ok(files.has('_worker.js'), '漏了 _worker.js 会退回静态模式，代理失效');
    assert.ok(files.has('_routes.json'), '漏了 _routes.json 会让所有静态资源与音频都消耗函数额度');
    const routes = JSON.parse(readFileSync(new URL('../_routes.json', import.meta.url), 'utf8'));
    assert.equal(routes.version, 1);
    assert.deepEqual(routes.include, ['/sbproxy', '/sbproxy/*', '/lanmaospace.apk', '/lanmaospace.apk.sha256', '/lanmaospace-release.json']);
    assert.deepEqual(routes.exclude, []);
    const dirs = new Set(manifest.dirs || []);
    assert.ok(!dirs.has('functions'), 'functions 目录已随 Pages Functions 版代理删除，列入会让 cpSync ENOENT 打断构建');
    assert.ok(dirs.has('lib'), 'lib 目录仍需拷贝');
});

test('代理响应一律压成 no-store：_headers 管不到 worker 亲手造的响应', async () => {
    const keep = globalThis.fetch;
    globalThis.fetch = async () => new Response('[]', {
        status: 200,
        headers: { 'cache-control': 'public, max-age=600', 'content-encoding': 'gzip', 'content-length': '999' },
    });
    try {
        const response = await worker.fetch(page('/sbproxy/rest/v1/messages?select=id'), env);
        assert.equal(response.headers.get('cache-control'), 'no-store',
            '上游给了可缓存头就必须覆盖掉，否则某个用户的行数据会被边缘节点回给别人');
        // body 取回来时已经解压过了，再把上游的编码/长度挂回去等于对下一跳撒谎。
        assert.equal(response.headers.get('content-encoding'), null);
        assert.equal(response.headers.get('content-length'), null);
        assert.equal(await response.text(), '[]');
    } finally {
        globalThis.fetch = keep;
    }
});

test('/lanmaospace.apk 边缘流式反代：无需鉴权、透传 Range/缓存头并剥离敏感请求与上游响应头', async () => {
    const keep = globalThis.fetch;
    let captured;
    let cancelled = false;
    globalThis.fetch = async request => {
        captured = {
            url: request.url,
            method: request.method,
            redirect: request.redirect,
            cookie: request.headers.get('cookie'),
            authorization: request.headers.get('authorization'),
            apikey: request.headers.get('apikey'),
            origin: request.headers.get('origin'),
            referer: request.headers.get('referer'),
            range: request.headers.get('range'),
            ifNoneMatch: request.headers.get('if-none-match'),
            userAgent: request.headers.get('user-agent'),
        };
        return new Response('apk-binary', {
            status: 200,
            headers: {
                'content-length': '10136298',
                'etag': '"apk-etag"',
                'last-modified': 'Thu, 17 Dec 2026 04:00:00 GMT',
                'accept-ranges': 'bytes',
                'set-cookie': '_gh_sess=secret; HttpOnly',
                'x-github-request-id': '8BF7:414A0',
                'content-security-policy': "default-src 'none'",
            },
        });
    };
    try {
        const res = await worker.fetch(new Request(`${SITE}/lanmaospace.apk`, {
            headers: {
                cookie: 'session=secret',
                authorization: 'Bearer secret',
                origin: 'https://evil.example',
                referer: 'https://evil.example/page',
                range: 'bytes=0-1023',
                'if-none-match': '"old-etag"',
            },
        }), env);
        assert.equal(res.status, 200);
        assert.deepEqual(captured, {
            url: 'https://github.com/lanmaozdwyl/lanmaospace/releases/latest/download/lanmaospace.apk',
            method: 'GET',
            redirect: 'follow',
            cookie: null,
            authorization: null,
            apikey: null,
            origin: null,
            referer: null,
            range: 'bytes=0-1023',
            ifNoneMatch: '"old-etag"',
            userAgent: 'LanmaoSpace-Pages-Proxy/1.0',
        });
        assert.equal(res.headers.get('content-type'), 'application/vnd.android.package-archive');
        assert.equal(res.headers.get('content-disposition'), 'attachment; filename="lanmaospace.apk"');
        assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.match(res.headers.get('strict-transport-security') || '', /max-age=31536000/);
        assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
        assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
        assert.equal(res.headers.get('etag'), '"apk-etag"');
        assert.equal(res.headers.get('accept-ranges'), 'bytes');
        assert.equal(res.headers.get('content-length'), '10136298');
        assert.equal(res.headers.get('set-cookie'), null);
        assert.equal(res.headers.get('x-github-request-id'), null);
        assert.equal(res.headers.get('content-security-policy'), null);
        assert.equal(await res.text(), 'apk-binary');

        // Range 206 与 HEAD 响应体处理
        globalThis.fetch = async request => new Response('partial', {
            status: 206,
            headers: {
                'content-range': 'bytes 0-6/10136298',
                'content-length': '7',
                'accept-ranges': 'bytes',
            },
        });
        const partial = await worker.fetch(new Request(`${SITE}/lanmaospace.apk`, {
            headers: { range: 'bytes=0-6' },
        }), env);
        assert.equal(partial.status, 206);
        assert.equal(partial.headers.get('content-range'), 'bytes 0-6/10136298');
        assert.equal(await partial.text(), 'partial');

        globalThis.fetch = async request => {
            assert.equal(request.method, 'HEAD');
            return {
                status: 200,
                headers: new Headers({ 'content-length': '10136298', 'accept-ranges': 'bytes' }),
                body: { cancel: async () => { cancelled = true; } },
            };
        };
        const head = await worker.fetch(new Request(`${SITE}/lanmaospace.apk`, { method: 'HEAD' }), env);
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('content-length'), '10136298');
        assert.equal(await head.text(), '');
        assert.equal(cancelled, true);

        // SHA-256 校验文件接口
        globalThis.fetch = async request => {
            assert.equal(request.url, 'https://github.com/lanmaozdwyl/lanmaospace/releases/latest/download/lanmaospace.apk.sha256');
            return new Response('deee1619  lanmaospace.apk\n', { status: 200 });
        };
        const sha = await worker.fetch(new Request(`${SITE}/lanmaospace.apk.sha256`), env);
        assert.equal(sha.status, 200);
        assert.equal(sha.headers.get('content-type'), 'text/plain; charset=utf-8');
        assert.equal(sha.headers.get('content-disposition'), 'inline; filename="lanmaospace.apk.sha256"');
        assert.equal(await sha.text(), 'deee1619  lanmaospace.apk\n');

        // 416 Range Not Satisfiable 禁止缓存错误状态
        globalThis.fetch = async () => new Response(null, {
            status: 416,
            headers: { 'content-range': 'bytes */10136298' },
        });
        const r416 = await worker.fetch(new Request(`${SITE}/lanmaospace.apk`, {
            headers: { range: 'bytes=99999999-' },
        }), env);
        assert.equal(r416.status, 416);
        assert.equal(r416.headers.get('cache-control'), 'no-store');
        assert.equal(r416.headers.get('content-range'), 'bytes */10136298');
    } finally {
        globalThis.fetch = keep;
    }
});

test('/lanmaospace.apk 方法限制、精确路径回退与上游异常 502 防缓存', async () => {
    const keep = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response('ok', { status: 200 }); };
    try {
        for (const method of ['POST', 'DELETE']) {
            const res = await worker.fetch(new Request(`${SITE}/lanmaospace.apk`, { method }), env);
            assert.equal(res.status, 405, method);
            assert.equal(res.headers.get('allow'), 'GET, HEAD');
            assert.equal(res.headers.get('cache-control'), 'no-store');
            assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        }
        assert.equal(calls, 0);

        // 非白名单相似路径交回静态资源，不触发外部代理
        for (const path of ['/lanmaospace.apk.bak', '/lanmaospace.apk/extra']) {
            assetsCalls.length = 0;
            const res = await worker.fetch(new Request(`${SITE}${path}`), env);
            assert.equal(res.status, 200, path);
            assert.equal(await res.text(), 'asset');
            assert.ok(assetsCalls.some(u => u.endsWith(path)));
        }
        assert.equal(calls, 0);

        // 上游返回异常状态或抛网络错误一律回 502 且 no-store
        for (const statusCode of [404, 500]) {
            let drained = false;
            globalThis.fetch = async () => ({
                status: statusCode,
                headers: new Headers({ 'cache-control': 'public, max-age=600' }),
                body: { cancel: async () => { drained = true; } },
            });
            const errRes = await worker.fetch(new Request(`${SITE}/lanmaospace.apk`), env);
            assert.equal(errRes.status, 502);
            assert.equal(errRes.headers.get('cache-control'), 'no-store');
            assert.equal(errRes.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(drained, true);
        }

        globalThis.fetch = async () => { throw new Error('network down'); };
        const netErr = await worker.fetch(new Request(`${SITE}/lanmaospace.apk`), env);
        assert.equal(netErr.status, 502);
        assert.equal(netErr.headers.get('cache-control'), 'no-store');
        assert.equal(netErr.headers.get('x-content-type-options'), 'nosniff');
    } finally {
        globalThis.fetch = keep;
    }
});

test('/lanmaospace-release.json 边缘版本元数据反代：返回 JSON 缓存策略与方法/异常隔离', async () => {
    const keep = globalThis.fetch;
    let requestedUrl = '';
    const sampleMeta = JSON.stringify({
        version: '1.3.42',
        apkUrl: `${SITE}/lanmaospace.apk`,
        apkSize: 10136298,
    });
    try {
        globalThis.fetch = async request => {
            requestedUrl = request.url;
            return new Response(sampleMeta, {
                status: 200,
                headers: {
                    'content-length': String(sampleMeta.length),
                    'set-cookie': 'secret=1',
                },
            });
        };
        const res = await worker.fetch(new Request(`${SITE}/lanmaospace-release.json`), env);
        assert.equal(res.status, 200);
        assert.equal(requestedUrl, 'https://github.com/lanmaozdwyl/lanmaospace/releases/latest/download/lanmaospace-release.json');
        assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
        assert.equal(res.headers.get('content-disposition'), 'inline; filename="lanmaospace-release.json"');
        assert.equal(res.headers.get('cache-control'), 'public, max-age=180');
        assert.equal(res.headers.get('set-cookie'), null);
        assert.deepEqual(await res.json(), JSON.parse(sampleMeta));

        const headRes = await worker.fetch(new Request(`${SITE}/lanmaospace-release.json`, { method: 'HEAD' }), env);
        assert.equal(headRes.status, 200);
        assert.equal(await headRes.text(), '');

        const postRes = await worker.fetch(new Request(`${SITE}/lanmaospace-release.json`, { method: 'POST' }), env);
        assert.equal(postRes.status, 405);
        assert.equal(postRes.headers.get('allow'), 'GET, HEAD');
        assert.equal(postRes.headers.get('cache-control'), 'no-store');

        for (const badStatus of [404, 500]) {
            let cancelled = false;
            globalThis.fetch = async () => ({
                status: badStatus,
                headers: new Headers(),
                body: { cancel: async () => { cancelled = true; } },
            });
            const errRes = await worker.fetch(new Request(`${SITE}/lanmaospace-release.json`), env);
            assert.equal(errRes.status, 502);
            assert.equal(errRes.headers.get('cache-control'), 'no-store');
            assert.equal(cancelled, true);
        }
    } finally {
        globalThis.fetch = keep;
    }
});
