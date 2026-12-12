import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createSmartSupabaseFetch,
    getCachedSession,
    invalidateSessionCache,
    resetClient,
} from '../lib/supabase-client.js';

const SUPABASE_BASE = 'https://kyhhzaftsyakibdisiqj.supabase.co';
const SITE_ORIGIN = 'https://lanmaospace-app.pages.dev';

test('/auth/v1 与 /realtime/v1 即使直连网络失败也绝不走 /sbproxy', async () => {
    const seenUrls = [];
    const smartFetch = createSmartSupabaseFetch({
        baseUrl: SUPABASE_BASE,
        proxyOrigin: SITE_ORIGIN,
        fetchImpl: async (url) => {
            seenUrls.push(String(url));
            throw new TypeError('Failed to fetch');
        },
    });

    await assert.rejects(() => smartFetch(`${SUPABASE_BASE}/auth/v1/token?grant_type=password`, {method: 'POST', body: '{}'}), TypeError);
    await assert.rejects(() => smartFetch(`${SUPABASE_BASE}/realtime/v1/websocket`, {method: 'GET'}), TypeError);
    assert.deepEqual(seenUrls, [
        `${SUPABASE_BASE}/auth/v1/token?grant_type=password`,
        `${SUPABASE_BASE}/realtime/v1/websocket`,
    ]);
});

test('/rest/v1 与 /storage/v1 直连正常或返回业务 HTTP 状态时不触发代理回退', async () => {
    const seenUrls = [];
    const smartFetch = createSmartSupabaseFetch({
        baseUrl: SUPABASE_BASE,
        proxyOrigin: SITE_ORIGIN,
        fetchImpl: async (url) => {
            seenUrls.push(String(url));
            return new Response('{"error":"unauthorized"}', {status: 401});
        },
    });

    const res = await smartFetch(`${SUPABASE_BASE}/rest/v1/messages?select=id`, {method: 'GET'});
    assert.equal(res.status, 401);
    assert.deepEqual(seenUrls, [`${SUPABASE_BASE}/rest/v1/messages?select=id`]);
});

test('/rest/v1 与 /storage/v1 直连超时或断连自动回退 /sbproxy，并记住健康代理路由直至冷却结束', async () => {
    const seenUrls = [];
    let currentTime = 1000;
    const routeState = {mode: 'direct', proxyUntil: 0};
    let directHealthy = false;

    const smartFetch = createSmartSupabaseFetch({
        baseUrl: SUPABASE_BASE,
        proxyOrigin: SITE_ORIGIN,
        timeoutMs: 25,
        proxyCooldownMs: 60_000,
        routeState,
        now: () => currentTime,
        fetchImpl: async (url, init = {}) => {
            const href = typeof url === 'string' ? url : url.url;
            seenUrls.push(href);
            if (href.startsWith(SUPABASE_BASE)) {
                if (!directHealthy) {
                    return new Promise((_resolve, reject) => {
                        init.signal?.addEventListener('abort', () => {
                            const err = new Error('aborted');
                            err.name = 'AbortError';
                            reject(err);
                        }, {once: true});
                    });
                }
                return new Response('[{"ok":1}]', {status: 200});
            }
            return new Response('[{"via":"proxy"}]', {status: 200});
        },
    });

    const first = await smartFetch(`${SUPABASE_BASE}/rest/v1/messages?select=id`, {method: 'GET'});
    assert.equal(await first.text(), '[{"via":"proxy"}]');
    assert.equal(routeState.mode, 'proxy');
    assert.deepEqual(seenUrls, [
        `${SUPABASE_BASE}/rest/v1/messages?select=id`,
        `${SITE_ORIGIN}/sbproxy/rest/v1/messages?select=id`,
    ]);

    // 冷却期内直接走代理，不再白等直连超时
    seenUrls.length = 0;
    const second = await smartFetch(`${SUPABASE_BASE}/storage/v1/object/public/avatars/a.png`, {method: 'GET'});
    assert.equal(second.status, 200);
    assert.deepEqual(seenUrls, [`${SITE_ORIGIN}/sbproxy/storage/v1/object/public/avatars/a.png`]);

    // 冷却期满后重新探测直连
    currentTime += 65_000;
    directHealthy = true;
    seenUrls.length = 0;
    const third = await smartFetch(`${SUPABASE_BASE}/rest/v1/messages?select=id`, {method: 'GET'});
    assert.equal(await third.text(), '[{"ok":1}]');
    assert.equal(routeState.mode, 'direct');
    assert.deepEqual(seenUrls, [`${SUPABASE_BASE}/rest/v1/messages?select=id`]);
});

test('调用方主动 abort 或不可复放流 body 不触发 /sbproxy 重试', async () => {
    const seenUrls = [];
    const smartFetch = createSmartSupabaseFetch({
        baseUrl: SUPABASE_BASE,
        proxyOrigin: SITE_ORIGIN,
        fetchImpl: async (url) => {
            seenUrls.push(String(url));
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
        },
    });

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => smartFetch(`${SUPABASE_BASE}/rest/v1/messages`, {method: 'GET', signal: ac.signal}));
    assert.equal(seenUrls.length, 0);

    seenUrls.length = 0;
    const stream = new ReadableStream({start(c) { c.enqueue(new Uint8Array([1, 2])); c.close(); }});
    await assert.rejects(() => smartFetch(`${SUPABASE_BASE}/storage/v1/object/upload`, {method: 'POST', body: stream}));
    assert.deepEqual(seenUrls, [`${SUPABASE_BASE}/storage/v1/object/upload`]);
});

test('getCachedSession 支持并发去重、TTL 复用，并在鉴权变更或主动失效后立即刷新', async () => {
    resetClient();
    let getSessionCalls = 0;
    let currentUser = 'user-a';
    let authHandler = null;
    let currentTime = 10_000;

    const fakeClient = {
        auth: {
            async getSession() {
                getSessionCalls += 1;
                await Promise.resolve();
                return {data: {session: currentUser ? {user: {id: currentUser}} : null}, error: null};
            },
            onAuthStateChange(fn) {
                authHandler = fn;
                return {data: {subscription: {unsubscribe() {}}}};
            },
        },
    };

    const [a, b, c] = await Promise.all([
        getCachedSession({client: fakeClient, now: () => currentTime}),
        getCachedSession({client: fakeClient, now: () => currentTime}),
        getCachedSession({client: fakeClient, now: () => currentTime}),
    ]);
    assert.equal(getSessionCalls, 1, '并发请求必须复用同一次 getSession');
    assert.equal(a.data.session.user.id, 'user-a');
    assert.equal(b.data.session.user.id, 'user-a');
    assert.equal(c.data.session.user.id, 'user-a');

    // TTL 内直接命中缓存
    currentTime += 1000;
    const d = await getCachedSession({client: fakeClient, now: () => currentTime});
    assert.equal(getSessionCalls, 1);
    assert.equal(d.data.session.user.id, 'user-a');

    // 鉴权变化立即失效缓存，防止切号串数据
    currentUser = 'user-b';
    authHandler('SIGNED_IN', {user: {id: 'user-b'}});
    const e = await getCachedSession({client: fakeClient, now: () => currentTime});
    assert.equal(getSessionCalls, 2);
    assert.equal(e.data.session.user.id, 'user-b');

    invalidateSessionCache();
    currentUser = null;
    const f = await getCachedSession({client: fakeClient, now: () => currentTime});
    assert.equal(getSessionCalls, 3);
    assert.equal(f.data.session, null);
});

test('服务端可能已收到的写操作不会自动重放，含未知 RPC、表写入和上传', async () => {
    for (const mode of ['direct', 'proxy']) {
        for (const [method, path] of [
            ['POST', 'rest/v1/rpc/guestbook_submit'], ['POST', 'rest/v1/rpc/new_rpc'],
            ['POST', 'rest/v1/rpc/ambient_delete_track_atomic'], ['PATCH', 'rest/v1/items'],
            ['PUT', 'storage/v1/object/bucket/test'], ['DELETE', 'rest/v1/items'],
        ]) {
            const seen = [];
            const fetch = createSmartSupabaseFetch({
                baseUrl: SUPABASE_BASE, proxyOrigin: SITE_ORIGIN,
                routeState: {mode, proxyUntil: Infinity},
                fetchImpl: async url => { seen.push(url); throw new TypeError('lost reply'); },
            });
            await assert.rejects(fetch(SUPABASE_BASE + '/' + path, {method, body: '{}'}), /lost reply/);
            assert.equal(seen.length, 1, path);
            assert.equal(seen[0].startsWith(SITE_ORIGIN), mode === 'proxy');
        }
    }
});

test('只读 RPC 仍能回退，静态站或不健康的代理不得被记为健康路由', async () => {
    for (const origin of [SITE_ORIGIN, 'https://lanmaospace.netlify.app', 'http://localhost:8000']) {
        const state = {mode: 'direct', proxyUntil: 0};
        const seen = [];
        let healthy = false;
        const fetch = createSmartSupabaseFetch({
            baseUrl: SUPABASE_BASE, proxyOrigin: origin, routeState: state,
            fetchImpl: async (url, init) => {
                seen.push(url);
                assert.equal(init.body, '{}');
                if (url.startsWith(SUPABASE_BASE)) throw new TypeError('no network');
                return healthy ? new Response('[]') : new Response('offline', {status: 503});
            },
        });
        const query = () => fetch(SUPABASE_BASE + '/rest/v1/rpc/ambient_track_quota', {method: 'POST', body: '{}'});
        await assert.rejects(query(), /no network/);
        assert.equal(state.mode, 'direct');
        assert.equal(seen.length, origin === SITE_ORIGIN ? 2 : 1);
        if (origin === SITE_ORIGIN) {
            healthy = true;
            assert.equal((await query()).status, 200);
            assert.equal(state.mode, 'proxy');
        }
    }
});

test('已选代理的 Request 保留正文与覆盖请求头，读请求遇到代理错误只回退一次', async () => {
    const state = {mode: 'proxy', proxyUntil: Infinity};
    const calls = [];
    const fetch = createSmartSupabaseFetch({
        baseUrl: SUPABASE_BASE, proxyOrigin: SITE_ORIGIN, routeState: state,
        fetchImpl: async (input, init) => {
            const req = new Request(input, init);
            calls.push([req.url, req.headers.get('x-test'), await req.text()]);
            return new Response('', {status: req.method === 'GET' && req.url.startsWith(SITE_ORIGIN) ? 502 : 200});
        },
    });
    const path = '/rest/v1/items';
    const override = {headers: {'x-test': 'present'}};
    await fetch(new Request(SUPABASE_BASE + path, {method: 'POST', body: 'content'}), override);
    await fetch(new Request(SUPABASE_BASE + path), override);
    assert.deepEqual(calls, [
        [SITE_ORIGIN + '/sbproxy' + path, 'present', 'content'],
        [SITE_ORIGIN + '/sbproxy' + path, 'present', ''],
        [SUPABASE_BASE + path, 'present', ''],
    ]);
    assert.equal(state.mode, 'direct');
});

test('FormData 音频使用上传时限，普通查询超时时间再短也不会中断上传', async () => {
    const body = new FormData();
    body.append('file', new Blob(['sound']), 'clip.mp3');
    const fetch = createSmartSupabaseFetch({
        baseUrl: SUPABASE_BASE, proxyOrigin: SITE_ORIGIN,
        timeoutMs: 1, uploadTimeoutMs: 5000,
        fetchImpl: async (_url, init) => {
            await new Promise(resolve => setTimeout(resolve, 12));
            assert.equal(init.signal.aborted, false);
            return new Response('{}');
        },
    });
    assert.equal((await fetch(SUPABASE_BASE + '/storage/v1/object/bucket/file', {method: 'POST', body})).status, 200);
});
