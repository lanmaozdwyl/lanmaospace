// 按账号隔离的统一共享缓存管理层（支持同源保活共享与退出一键清理）
import {sameOriginTopWindow} from './lifecycle.mjs';
import {onSessionInvalidated} from './session-store.mjs';

const localHubRegistry = new Map();

function createRawHub() {
    return {
        epoch: 0,
        userId: null,
        inFlightByUser: new Map(),
        snapshot: null,
        updatedAt: 0,
        listeners: new Set(),
    };
}

function resolveHubState(namespace, {shared = true, win = typeof window !== 'undefined' ? window : null} = {}) {
    if (!shared) return createRawHub();
    const topWin = sameOriginTopWindow(win);
    if (!topWin) {
        if (!localHubRegistry.has(namespace)) localHubRegistry.set(namespace, createRawHub());
        return localHubRegistry.get(namespace);
    }
    try {
        const registry = (topWin.__lanmaoCacheRegistry ??= new Map());
        if (!registry.has(namespace)) registry.set(namespace, createRawHub());
        return registry.get(namespace);
    } catch {
        if (!localHubRegistry.has(namespace)) localHubRegistry.set(namespace, createRawHub());
        return localHubRegistry.get(namespace);
    }
}

export function createAccountCacheHub(namespace, {shared = true, win = typeof window !== 'undefined' ? window : null} = {}) {
    const state = resolveHubState(namespace, {shared, win});

    function invalidate(nextUserId = null) {
        state.epoch += 1;
        state.snapshot = null;
        state.userId = nextUserId;
        state.updatedAt = 0;
        state.inFlightByUser.clear();
    }

    function ensureUser(userId) {
        if (!userId) {
            invalidate(null);
            return state.epoch;
        }
        if (state.userId && state.userId !== userId) {
            invalidate(userId);
        } else if (!state.userId) {
            state.userId = userId;
        }
        return state.epoch;
    }

    return {
        state,
        getEpoch: () => state.epoch,
        getUserId: () => state.userId,
        ensureUser,
        invalidate,
        getSnapshot(userId, maxAgeMs = 30000, now = () => Date.now()) {
            if (
                state.snapshot &&
                state.userId === userId &&
                state.snapshot.userId === userId &&
                now() - state.updatedAt < maxAgeMs
            ) {
                return state.snapshot;
            }
            return null;
        },
        setSnapshot(userId, reqEpoch, value, now = () => Date.now()) {
            if (state.epoch !== reqEpoch || state.userId !== userId) return false;
            state.snapshot = value;
            state.updatedAt = now();
            return true;
        },
        updateSnapshot(userId, updater, now = () => Date.now()) {
            if (!state.snapshot || state.userId !== userId || state.snapshot.userId !== userId) return false;
            state.snapshot = updater(state.snapshot);
            state.updatedAt = now();
            return true;
        },
        getInFlight(userId, reqEpoch = state.epoch) {
            const existing = state.inFlightByUser.get(userId);
            if (existing && existing.epoch === reqEpoch) return existing.promise;
            return null;
        },
        setInFlight(userId, reqEpoch, promise) {
            const entry = {promise, epoch: reqEpoch};
            state.inFlightByUser.set(userId, entry);
            return entry;
        },
        clearInFlight(userId, entry) {
            if (state.inFlightByUser.get(userId) === entry) {
                state.inFlightByUser.delete(userId);
            }
        },
        subscribe(fn) {
            if (typeof fn !== 'function') return () => {};
            state.listeners.add(fn);
            return () => state.listeners.delete(fn);
        },
        hasListener(fn) {
            return state.listeners.has(fn);
        },
        notify(event) {
            for (const fn of state.listeners) {
                try { fn(event); } catch {}
            }
        },
    };
}

export function clearAllAccountCaches(win = typeof window !== 'undefined' ? window : null) {
    for (const hub of localHubRegistry.values()) {
        hub.epoch += 1;
        hub.snapshot = null;
        hub.userId = null;
        hub.updatedAt = 0;
        hub.inFlightByUser.clear();
    }
    const topWin = sameOriginTopWindow(win);
    try {
        const registry = topWin?.__lanmaoCacheRegistry;
        if (registry instanceof Map) {
            for (const hub of registry.values()) {
                hub.epoch += 1;
                hub.snapshot = null;
                hub.userId = null;
                hub.updatedAt = 0;
                hub.inFlightByUser.clear();
            }
        }
    } catch {}
}

// 会话失效时自动隔离或清理跨账号共享缓存
onSessionInvalidated(() => {
    clearAllAccountCaches();
});
