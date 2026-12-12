// 全站统一会话状态缓存：同源保活框架共用单份会话快照与去重句柄
import {sameOriginTopWindow} from './lifecycle.mjs';
import {clearAllAccountCaches} from './cache-manager.mjs';

const DEFAULT_SESSION_TTL_MS = 5000;
const invalidationListeners = new Set();
let localSessionHub = createSessionHubState();

function createSessionHubState() {
    return {epoch: 0, inFlight: null, snapshot: null, updatedAt: 0, userId: null, signedOut: false};
}

export function getSessionHub(win = typeof window !== 'undefined' ? window : null) {
    const topWin = sameOriginTopWindow(win);
    if (!topWin) return localSessionHub;
    try {
        if (!topWin.__lanmaoSessionHub) {
            topWin.__lanmaoSessionHub = createSessionHubState();
        }
        return topWin.__lanmaoSessionHub;
    } catch {
        return localSessionHub;
    }
}

export function onSessionInvalidated(fn) {
    if (typeof fn !== 'function') return () => {};
    invalidationListeners.add(fn);
    return () => invalidationListeners.delete(fn);
}

export function invalidateSessionCache(win = typeof window !== 'undefined' ? window : null) {
    const hub = getSessionHub(win);
    resetSessionSnapshot(hub);
    hub.userId = null;
    hub.signedOut = false;
    clearAllAccountCaches(win);
    const top = sameOriginTopWindow(win);
    if (top) {
        try {
            delete top.__lanmaoAuthedUserId;
            delete top.__lanmaoAvatarCache;
            delete top.__lanmaoAvatarPromise;
        } catch {}
    }
    for (const fn of invalidationListeners) {
        try { fn(hub.epoch); } catch {}
    }
}

function resetSessionSnapshot(hub) {
    hub.epoch += 1;
    hub.snapshot = null;
    hub.updatedAt = 0;
    hub.inFlight = null;
}

export function bindAuthInvalidationOnce(client, win = typeof window !== 'undefined' ? window : null) {
    if (!client || client.__lanmaoSessionBound || !client.auth?.onAuthStateChange) return;
    const host = sameOriginTopWindow(win) || win;
    try {
        client.auth.onAuthStateChange((event, session) => {
            const hub = getSessionHub(host);
            const id = session?.user?.id || null;
            if (event === 'SIGNED_OUT' || !id || (hub.userId && hub.userId !== id)) {
                invalidateSessionCache(host);
                hub.signedOut = event === 'SIGNED_OUT' || !id;
            } else if (event !== 'INITIAL_SESSION') {
                // 同一用户刷新令牌，只清会话快照，保留正在加载的曲库与书架。
                resetSessionSnapshot(hub);
            }
            if (id && event !== 'SIGNED_OUT') {
                hub.userId = id;
                hub.signedOut = false;
            }
        });
        client.__lanmaoSessionBound = true;
    } catch {}
}

export async function getCachedSession({
    force = false,
    maxAgeMs = DEFAULT_SESSION_TTL_MS,
    client = null,
    getClient = null,
    now = () => Date.now(),
    win = typeof window !== 'undefined' ? window : null,
    retryOnChange = true,
} = {}) {
    const resolvedClient = client || (typeof getClient === 'function' ? await getClient() : null);
    if (!resolvedClient) {
        throw new Error('缺少 Supabase 客户端，无法读取会话。');
    }
    bindAuthInvalidationOnce(resolvedClient, win);
    const hub = getSessionHub(win);
    const reqEpoch = hub.epoch;

    if (hub.inFlight && hub.inFlight.epoch === reqEpoch) return hub.inFlight.promise;
    if (!force) {
        if (hub.snapshot && !hub.snapshot.error && now() - hub.updatedAt < maxAgeMs) {
            return {
                data: {session: hub.snapshot.data?.session || null},
                error: null,
            };
        }
    }

    const promise = (async () => {
        const res = await resolvedClient.auth.getSession();
        if (hub.epoch !== reqEpoch) {
            // 正在等待的旧页面同样不能收到前一个账号的数据。至多读取一次最新会话。
            if (hub.signedOut) return {data: {session: null}, error: null};
            if (!retryOnChange) return {data: {session: null}, error: new Error('账号状态已更新，请重试。')};
            return getCachedSession({client: resolvedClient, win, now, maxAgeMs, retryOnChange: false});
        }
        if (!res?.error) {
            const id = res?.data?.session?.user?.id || null;
            if (hub.userId && hub.userId !== id) invalidateSessionCache(win);
            hub.userId = id;
            hub.signedOut = !id;
            hub.snapshot = {
                data: {session: res?.data?.session || null},
                error: null,
            };
            hub.updatedAt = now();
        }
        return res;
    })();

    const entry = {epoch: reqEpoch, promise};
    hub.inFlight = entry;
    try {
        return await promise;
    } finally {
        if (hub.inFlight === entry) {
            hub.inFlight = null;
        }
    }
}
