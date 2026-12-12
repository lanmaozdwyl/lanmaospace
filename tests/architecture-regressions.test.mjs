import test from 'node:test';
import assert from 'node:assert/strict';
import {
    attachTopFocusHost,
    clearAllAccountCaches,
    createAccountCacheHub,
    dispatchPaneVisibility,
    getCachedSession,
    invalidateSessionCache,
    isPaneActive,
    onPaneVisibility,
    registerFocusHost,
} from '../lib/core/index.mjs';
import {createSmartSupabaseFetch} from '../lib/supabase-client.js';
import {createAmbientCloudStore} from '../lib/ambient-cloud.mjs';

test('D03 跨账号隔离：慢速请求途中切换账号不污染新账号缓存，退出一键清空全部命名空间', async () => {
    const topWin = {location: {origin: 'https://lanmaospace-app.pages.dev'}};
    topWin.top = topWin;

    const audioHub = createAccountCacheHub('ambient-cloud', {shared: true, win: topWin});
    const studyHub = createAccountCacheHub('study-data', {shared: true, win: topWin});

    // 1. 账号 A 发起慢请求期间切号为账号 B
    const epochA = audioHub.ensureUser('user-a');
    studyHub.ensureUser('user-a');
    studyHub.setSnapshot('user-a', studyHub.getEpoch(), {userId: 'user-a', plans: ['old-plan']});

    // 模拟切换成账号 B
    const epochB = audioHub.ensureUser('user-b');
    assert.notEqual(epochB, epochA);
    assert.equal(audioHub.setSnapshot('user-a', epochA, {userId: 'user-a', tracks: [{id: 'secret-a'}]}), false, '过期在途回包不能写入新账号快照');
    assert.equal(audioHub.getSnapshot('user-b'), null);

    // 账号 B 正常写入各自命名空间缓存
    assert.equal(audioHub.setSnapshot('user-b', epochB, {userId: 'user-b', tracks: [{id: 'track-b'}]}), true);
    assert.equal(audioHub.getSnapshot('user-b').tracks[0].id, 'track-b');

    // 2. 退出登录 / 会话失效时一键清空全部共享缓存命名空间
    clearAllAccountCaches(topWin);
    assert.equal(audioHub.getSnapshot('user-b'), null);
    assert.equal(studyHub.getSnapshot('user-a'), null);
});

test('D03 跨页面协作：主框架、阅读器、学习空间共享单一会话与番茄钟宿主并同步显隐状态', async () => {
    const createWin = () => {
        const listeners = new Map();
        return {
            location: {origin: 'https://lanmaospace-app.pages.dev'},
            CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
            addEventListener(k, fn) {
                if (!listeners.has(k)) listeners.set(k, []);
                listeners.get(k).push(fn);
            },
            removeEventListener(k, fn) {
                listeners.set(k, (listeners.get(k) || []).filter(item => item !== fn));
            },
            dispatchEvent(ev) {
                for (const fn of listeners.get(ev.type) || []) fn(ev);
            },
        };
    };

    const hostWin = createWin();
    hostWin.top = hostWin;
    const readerWin = createWin();
    readerWin.top = hostWin;
    const studyWin = createWin();
    studyWin.top = hostWin;

    // 1. 三个同源页面并发鉴权仅触发 1 次 getSession()
    let sessionCalls = 0;
    const fakeClient = {
        auth: {
            async getSession() {
                sessionCalls += 1;
                await Promise.resolve();
                return {data: {session: {user: {id: 'shared-u1'}}}, error: null};
            },
            onAuthStateChange() {},
        },
    };
    const [s1, s2, s3] = await Promise.all([
        getCachedSession({client: fakeClient, win: hostWin}),
        getCachedSession({client: fakeClient, win: readerWin}),
        getCachedSession({client: fakeClient, win: studyWin}),
    ]);
    assert.equal(sessionCalls, 1);
    assert.equal(s1.data.session.user.id, 'shared-u1');
    assert.equal(s2.data.session.user.id, 'shared-u1');
    assert.equal(s3.data.session.user.id, 'shared-u1');
    invalidateSessionCache(hostWin);

    // 2. 子框架等待并接入顶层番茄钟宿主
    let attachedOnReader = null;
    attachTopFocusHost(readerWin, host => { attachedOnReader = host; return true; });
    assert.equal(attachedOnReader, null);

    const hostApi = {id: 'single-focus-host'};
    registerFocusHost(hostWin, hostApi);
    assert.equal(attachedOnReader, hostApi, '顶层注册就绪后，保活子框架立即自动绑定');

    let attachedOnStudy = null;
    attachTopFocusHost(studyWin, host => { attachedOnStudy = host; return true; });
    assert.equal(attachedOnStudy, hostApi);

    // 3. 生命周期可见性精确同步到各子框架
    const readerDoc = {documentElement: {dataset: {}}};
    const seen = [];
    const unsub = onPaneVisibility(readerWin, readerDoc, active => seen.push(active));
    dispatchPaneVisibility(readerWin, readerDoc, 'reader', true, hostWin);
    assert.equal(isPaneActive(readerDoc), true);
    dispatchPaneVisibility(readerWin, readerDoc, 'reader', false, hostWin);
    assert.equal(isPaneActive(readerDoc), false);
    assert.deepEqual(seen, [true, false]);
    unsub();
});

test('D03 弱网组合回退：/rest 与 /storage 超时自动切 /sbproxy 拉取曲库与音频，/auth 始终直连', async () => {
    const SUPABASE_BASE = 'https://kyhhzaftsyakibdisiqj.supabase.co';
    const SITE_ORIGIN = 'https://lanmaospace-app.pages.dev';
    const seen = [];
    let directBroken = true;
    const routeState = {mode: 'direct', proxyUntil: 0};

    const smartFetch = createSmartSupabaseFetch({
        baseUrl: SUPABASE_BASE,
        proxyOrigin: SITE_ORIGIN,
        timeoutMs: 20,
        proxyCooldownMs: 60_000,
        routeState,
        fetchImpl: async (url, init = {}) => {
            const href = typeof url === 'string' ? url : url.url;
            seen.push(href);
            if (href.startsWith(SUPABASE_BASE)) {
                if (directBroken) {
                    if (!init.signal) {
                        throw new TypeError('Failed to fetch');
                    }
                    return new Promise((_resolve, reject) => {
                        init.signal.addEventListener('abort', () => {
                            const err = new Error('timeout');
                            err.name = 'AbortError';
                            reject(err);
                        }, {once: true});
                    });
                }
                return new Response('[]', {status: 200});
            }
            if (href.includes('/sbproxy/rest/v1/user_ambient_tracks')) {
                return new Response(JSON.stringify([
                    {id: 'tr1', user_id: 'u1', title: '雨声', file_path: 'u1/rain.mp3', mime_type: 'audio/mpeg', size_bytes: 4, created_at: '2026-12-12T00:00:00Z'},
                ]), {status: 200, headers: {'Content-Type': 'application/json'}});
            }
            if (href.includes('/sbproxy/storage/v1/object/ambient-tracks/u1/rain.mp3')) {
                return new Response(new Uint8Array([10, 20, 30, 40]), {status: 200});
            }
            return new Response('{}', {status: 404});
        },
    });

    // 1. /auth/v1 即使直连挂掉也绝不切 /sbproxy
    await assert.rejects(() => smartFetch(`${SUPABASE_BASE}/auth/v1/user`, {method: 'GET'}));

    // 2. 用 smartFetch 驱动 createAmbientCloudStore 拉曲库与下载音频
    const memoryCache = new Map();
    const fakeClient = {
        auth: {
            async getSession() { return {data: {session: {user: {id: 'u1'}}}, error: null}; },
            onAuthStateChange() { return {data: {subscription: {unsubscribe() {}}}}; },
        },
        async rpc() {
            return {data: null, error: {code: 'PGRST202', message: 'missing'}};
        },
        from(table) {
            return {
                select() { return this; },
                eq() { return this; },
                async order() {
                    const res = await smartFetch(`${SUPABASE_BASE}/rest/v1/${table}?select=*`, {method: 'GET'});
                    return {data: await res.json(), error: null};
                },
            };
        },
        storage: {
            from(bucket) {
                return {
                    async download(path) {
                        const res = await smartFetch(`${SUPABASE_BASE}/storage/v1/object/${bucket}/${path}`, {method: 'GET'});
                        return {data: res, error: null};
                    },
                };
            },
        },
    };

    const store = createAmbientCloudStore({
        getClient: async () => fakeClient,
        cache: {
            async get(id) { return memoryCache.get(id) || null; },
            async put(id, _p, buf) { memoryCache.set(id, buf); },
            async remove(id) { memoryCache.delete(id); },
            async clear() { memoryCache.clear(); },
        },
    });

    const loaded = await store.load({force: true});
    assert.equal(loaded.tracks.length, 1);
    assert.equal(routeState.mode, 'proxy');

    seen.length = 0;
    const downloaded = await store.download(loaded.tracks[0]);
    assert.equal(downloaded.arrayBuffer.byteLength, 4);
    assert.deepEqual(seen, [`${SITE_ORIGIN}/sbproxy/storage/v1/object/ambient-tracks/u1/rain.mp3`], '冷却期内音频下载免等待直走 /sbproxy');
});

test('切号和注销期间返回的旧会话不会交给正在等待的任何页面', async () => {
    for (const logout of [true, false]) {
        const win = {location: {origin: 'https://app.invalid'}, __lanmaoAvatarCache: {userId: 'a'}};
        win.top = win;
        let finish, auth;
        let reads = 0;
        const session = id => ({data: {session: {user: {id}}}, error: null});
        const client = {auth: {
            onAuthStateChange(handler) { auth = handler; },
            getSession() {
                reads++;
                if (reads > 1) return Promise.resolve(session('b'));
                return new Promise(resolve => { finish = resolve; });
            },
        }};
        const first = getCachedSession({client, win});
        const second = getCachedSession({client, win});
        auth('INITIAL_SESSION', {user: {id: 'a'}});
        auth(logout ? 'SIGNED_OUT' : 'SIGNED_IN', logout ? null : {user: {id: 'b'}});
        finish(session('a'));
        for (const result of await Promise.all([first, second])) {
            assert.equal(result.data.session?.user?.id, logout ? undefined : 'b');
        }
        assert.equal(reads, logout ? 1 : 2);
        assert.equal(win.__lanmaoAvatarCache, undefined);
    }
});

test('子框架与顶层 Map 构造器不同，刷新令牌保留曲库，退出时清空', async () => {
    const {runInNewContext} = await import('node:vm');
    const win = {location: {origin: 'https://app.invalid'}, __lanmaoCacheRegistry: runInNewContext('new Map()')};
    win.top = win;
    const child = {location: win.location, top: win};
    const hub = createAccountCacheHub('audio', {win: child});
    let auth;
    const user = {id: 'user1'};
    const client = {auth: {
        onAuthStateChange(handler) { auth = handler; },
        async getSession() { return {data: {session: {user}}, error: null}; },
    }};
    await getCachedSession({client, win: child});
    hub.setSnapshot(user.id, hub.ensureUser(user.id), {userId: user.id, tracks: [1]});
    auth('TOKEN_REFRESHED', {user});
    assert.deepEqual(hub.getSnapshot(user.id).tracks, [1]);
    auth('SIGNED_OUT', null);
    assert.equal(hub.getSnapshot(user.id), null);
});
