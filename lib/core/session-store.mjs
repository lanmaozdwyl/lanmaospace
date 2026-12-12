// 全站统一会话状态缓存：同源保活框架共用单份会话快照与去重句柄
import {sameOriginTopWindow} from './lifecycle.mjs';

const DEFAULT_SESSION_TTL_MS = 5000;
const invalidationListeners = new Set();
let localSessionHub = createSessionHubState();

function createSessionHubState() {
    return {epoch: 0, inFlight: null, snapshot: null, updatedAt: 0};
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
    hub.epoch += 1;
    hub.snapshot = null;
    hub.updatedAt = 0;
    hub.inFlight = null;
    for (const fn of invalidationListeners) {
        try { fn(hub.epoch); } catch {}
    }
}

export function bindAuthInvalidationOnce(client, win = typeof window !== 'undefined' ? window : null) {
    if (!client || client.__lanmaoSessionBound) return;
    client.__lanmaoSessionBound = true;
    try {
        client.auth?.onAuthStateChange?.(() => {
            invalidateSessionCache(win);
        });
    } catch {}
}

export async function getCachedSession({
    force = false,
    maxAgeMs = DEFAULT_SESSION_TTL_MS,
    client = null,
    getClient = null,
    now = () => Date.now(),
    win = typeof window !== 'undefined' ? window : null,
} = {}) {
    const resolvedClient = client || (typeof getClient === 'function' ? await getClient() : null);
    if (!resolvedClient) {
        throw new Error('缺少 Supabase 客户端，无法读取会话。');
    }
    bindAuthInvalidationOnce(resolvedClient, win);
    const hub = getSessionHub(win);
    const reqEpoch = hub.epoch;

    if (!force) {
        if (hub.inFlight && hub.inFlight.epoch === reqEpoch) {
            return hub.inFlight.promise;
        }
        if (hub.snapshot && !hub.snapshot.error && now() - hub.updatedAt < maxAgeMs) {
            return {
                data: {session: hub.snapshot.data?.session || null},
                error: null,
            };
        }
    }

    const promise = (async () => {
        const res = await resolvedClient.auth.getSession();
        if (hub.epoch === reqEpoch && !res?.error) {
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
