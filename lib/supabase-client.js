// Lanmao Space 共享 Supabase 客户端初始化模块。
// 全站同源保活框架只创建一次客户端实例，避免重复配置校验、SDK 初始化与重复 getSession()。
// SDK 自托管在 lib/vendor，CSP 的 script-src 因此收紧到只剩 'self'。
// 国内线路采用“直连优先 + /rest 与 /storage 超时/断连自动回退 /sbproxy”，
// /auth 与 /realtime 始终保持直连，严守 _worker.js 安全边界。

const SUPABASE_SDK_URL = "/lib/vendor/supabase-js-2.39.0.mjs";
const PROXY_ALLOWED_ROOTS = ["/rest/v1", "/storage/v1"];
const DEFAULT_DIRECT_TIMEOUT_MS = 6000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 30000;
const DEFAULT_PROXY_COOLDOWN_MS = 5 * 60 * 1000;
const DEFAULT_SESSION_TTL_MS = 5000;

let clientPromise = null;
let localSessionHub = createSessionHubState();
let localRouteState = { mode: "direct", proxyUntil: 0 };

function createSessionHubState() {
    return { epoch: 0, inFlight: null, snapshot: null, updatedAt: 0 };
}

function sameOriginTopWindow() {
    try {
        const win = globalThis.window;
        if (!win) return null;
        const topWin = win.top || win;
        if (topWin !== win && topWin.location?.origin !== win.location?.origin) return null;
        return topWin;
    } catch {
        return null;
    }
}

function getSessionHub() {
    const topWin = sameOriginTopWindow();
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

function getSharedRouteState() {
    const topWin = sameOriginTopWindow();
    if (!topWin) return localRouteState;
    try {
        if (!topWin.__lanmaoSupabaseRouteState) {
            topWin.__lanmaoSupabaseRouteState = { mode: "direct", proxyUntil: 0 };
        }
        return topWin.__lanmaoSupabaseRouteState;
    } catch {
        return localRouteState;
    }
}

function isProxyablePath(pathname) {
    return PROXY_ALLOWED_ROOTS.some(
        (root) => pathname === root || pathname.startsWith(`${root}/`)
    );
}

function isValidProxyOrigin(origin, baseOrigin) {
    if (!origin || typeof origin !== "string") return false;
    try {
        const parsed = new URL(origin);
        return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin !== baseOrigin;
    } catch {
        return false;
    }
}

function isReplayableBody(method, body) {
    const upper = String(method || "GET").toUpperCase();
    if (upper === "GET" || upper === "HEAD") return true;
    if (body === undefined || body === null) return true;
    if (typeof body === "string") return true;
    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return true;
    if (typeof FormData !== "undefined" && body instanceof FormData) return true;
    if (typeof Blob !== "undefined" && body instanceof Blob) return true;
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
    return false;
}

function bodyByteLength(body) {
    if (!body) return 0;
    if (typeof body === "string") return body.length;
    if (typeof body.size === "number") return body.size;
    if (typeof body.byteLength === "number") return body.byteLength;
    return 0;
}

function resolveRequestMeta(input, init) {
    const isReq = typeof Request !== "undefined" && input instanceof Request;
    const rawUrl = isReq ? input.url : String(input || "");
    const method = (init?.method || (isReq ? input.method : "GET") || "GET").toUpperCase();
    const signal = init?.signal ?? (isReq ? input.signal : undefined);
    const hasCustomBody = init && Object.hasOwn(init, "body");
    const body = hasCustomBody ? init.body : (isReq ? input.body : undefined);
    return { isReq, rawUrl, method, signal, body };
}

function isNetworkOrTimeoutError(error, callerAborted) {
    if (callerAborted) return false;
    if (!error) return false;
    if (error.__lanmaoTimeout) return true;
    const name = String(error?.name || "");
    if (name === "AbortError" || name === "TimeoutError" || name === "TypeError") return true;
    const msg = String(error?.message || error || "");
    return /failed to fetch|networkerror|load failed|fetch failed|network request failed|timeout|timed out|econnreset|enotfound|etimedout/i.test(msg);
}

async function fetchWithTimeout(fetchImpl, input, init, timeoutMs, externalSignal) {
    if (externalSignal?.aborted) {
        const err = new Error("Request aborted");
        err.name = "AbortError";
        throw err;
    }
    if (!timeoutMs || timeoutMs <= 0 || typeof AbortController !== "function") {
        return fetchImpl(input, init);
    }

    const controller = new AbortController();
    let timedOut = false;
    let onExternalAbort = null;
    if (externalSignal && typeof externalSignal.addEventListener === "function") {
        onExternalAbort = () => controller.abort(externalSignal.reason);
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);
    timer?.unref?.();

    const nextInit = init ? { ...init, signal: controller.signal } : { signal: controller.signal };
    try {
        return await fetchImpl(input, nextInit);
    } catch (error) {
        if (timedOut && !externalSignal?.aborted) {
            throw Object.assign(new Error(`Supabase request timed out after ${timeoutMs}ms`), {
                name: "TimeoutError",
                __lanmaoTimeout: true,
                cause: error,
            });
        }
        throw error;
    } finally {
        clearTimeout(timer);
        if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === "function") {
            externalSignal.removeEventListener("abort", onExternalAbort);
        }
    }
}

export function createSmartSupabaseFetch({
    baseUrl,
    proxyOrigin,
    fetchImpl = (...args) => globalThis.fetch(...args),
    timeoutMs = DEFAULT_DIRECT_TIMEOUT_MS,
    uploadTimeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
    proxyCooldownMs = DEFAULT_PROXY_COOLDOWN_MS,
    routeState = { mode: "direct", proxyUntil: 0 },
    now = () => Date.now(),
} = {}) {
    let baseOrigin = "";
    try {
        baseOrigin = new URL(baseUrl).origin;
    } catch {
        baseOrigin = "";
    }
    const canUseProxyOrigin = isValidProxyOrigin(proxyOrigin, baseOrigin);

    return async function smartSupabaseFetch(input, init) {
        const meta = resolveRequestMeta(input, init);
        let targetUrl = null;
        try {
            targetUrl = new URL(meta.rawUrl, baseOrigin || undefined);
        } catch {
            return fetchImpl(input, init);
        }

        const allowProxy = Boolean(
            canUseProxyOrigin &&
            baseOrigin &&
            targetUrl.origin === baseOrigin &&
            isProxyablePath(targetUrl.pathname)
        );
        if (!allowProxy) {
            return fetchImpl(input, init);
        }

        const retryable = meta.isReq
            ? (meta.method === "GET" || meta.method === "HEAD")
            : isReplayableBody(meta.method, meta.body);
        const proxyUrl = `${proxyOrigin}/sbproxy${targetUrl.pathname}${targetUrl.search}`;
        const activeTimeout = bodyByteLength(meta.body) > 256 * 1024 ? uploadTimeoutMs : timeoutMs;

        const callProxy = () => {
            if (meta.isReq) {
                const cloned = input.clone();
                const reqHeaders = new Headers(cloned.headers);
                const nextReq = new Request(proxyUrl, {
                    method: cloned.method,
                    headers: reqHeaders,
                    signal: meta.signal,
                });
                return fetchWithTimeout(fetchImpl, nextReq, undefined, activeTimeout, meta.signal);
            }
            return fetchWithTimeout(fetchImpl, proxyUrl, init, activeTimeout, meta.signal);
        };

        const callDirect = () => {
            if (meta.isReq && retryable) {
                return fetchWithTimeout(fetchImpl, input.clone(), undefined, activeTimeout, meta.signal);
            }
            return fetchWithTimeout(fetchImpl, input, init, activeTimeout, meta.signal);
        };

        const preferProxy = routeState.mode === "proxy" && now() < routeState.proxyUntil;
        if (preferProxy) {
            try {
                return await callProxy();
            } catch (proxyError) {
                if (!retryable || !isNetworkOrTimeoutError(proxyError, Boolean(meta.signal?.aborted))) {
                    throw proxyError;
                }
                routeState.mode = "direct";
                routeState.proxyUntil = 0;
                return callDirect();
            }
        }

        routeState.mode = "direct";
        try {
            return await callDirect();
        } catch (directError) {
            if (!retryable || !isNetworkOrTimeoutError(directError, Boolean(meta.signal?.aborted))) {
                throw directError;
            }
            const res = await callProxy();
            routeState.mode = "proxy";
            routeState.proxyUntil = now() + proxyCooldownMs;
            return res;
        }
    };
}

function validateConfig(config) {
    const url = config && typeof config.url === "string" ? config.url : "";
    const anonKey = config && typeof config.anonKey === "string" ? config.anonKey : "";
    return (
        url.startsWith("https://") &&
        url.includes(".supabase.co") &&
        anonKey.length >= 20 &&
        !anonKey.startsWith("YOUR-")
    );
}

export function isConfigured() {
    return validateConfig(window.LANMAO_MEMO_CONFIG);
}

export function getConfigError() {
    return "登录还没有接好：请店主先在 Supabase 后台完成配置，再打开这个页面。";
}

export function invalidateSessionCache() {
    const hub = getSessionHub();
    hub.epoch += 1;
    hub.snapshot = null;
    hub.updatedAt = 0;
    hub.inFlight = null;
}

function bindAuthInvalidationOnce(client) {
    if (!client || client.__lanmaoSessionBound) return;
    client.__lanmaoSessionBound = true;
    try {
        client.auth?.onAuthStateChange?.(() => {
            invalidateSessionCache();
        });
    } catch {}
}

export async function getCachedSession({
    force = false,
    maxAgeMs = DEFAULT_SESSION_TTL_MS,
    client = null,
    now = () => Date.now(),
} = {}) {
    const resolvedClient = client || (await getSupabase());
    bindAuthInvalidationOnce(resolvedClient);
    const hub = getSessionHub();
    const reqEpoch = hub.epoch;

    if (!force) {
        if (hub.inFlight && hub.inFlight.epoch === reqEpoch) {
            return hub.inFlight.promise;
        }
        if (
            hub.snapshot &&
            !hub.snapshot.error &&
            now() - hub.updatedAt < maxAgeMs
        ) {
            return {
                data: { session: hub.snapshot.data?.session || null },
                error: null,
            };
        }
    }

    const promise = (async () => {
        const res = await resolvedClient.auth.getSession();
        if (hub.epoch === reqEpoch && !res?.error) {
            hub.snapshot = {
                data: { session: res?.data?.session || null },
                error: null,
            };
            hub.updatedAt = now();
        }
        return res;
    })();

    const entry = { epoch: reqEpoch, promise };
    hub.inFlight = entry;
    try {
        return await promise;
    } finally {
        if (hub.inFlight === entry) {
            hub.inFlight = null;
        }
    }
}

export async function getSupabase() {
    if (clientPromise) return clientPromise;
    clientPromise = (async () => {
        const config = window.LANMAO_MEMO_CONFIG;
        if (!validateConfig(config)) {
            throw new Error(getConfigError());
        }

        const topWin = sameOriginTopWindow();
        try {
            const shared = topWin?.__lanmaoSupabaseHost;
            if (shared && shared.url === config.url && shared.anonKey === config.anonKey && shared.client) {
                bindAuthInvalidationOnce(shared.client);
                return shared.client;
            }
        } catch {}

        const { createClient } = await import(SUPABASE_SDK_URL);
        const smartFetch = createSmartSupabaseFetch({
            baseUrl: config.url,
            proxyOrigin: globalThis.window?.location?.origin,
            routeState: getSharedRouteState(),
        });
        const client = createClient(config.url, config.anonKey, {
            global: { fetch: smartFetch },
        });
        bindAuthInvalidationOnce(client);

        try {
            if (topWin) {
                topWin.__lanmaoSupabaseHost = {
                    url: config.url,
                    anonKey: config.anonKey,
                    client,
                };
            }
        } catch {}

        return client;
    })().catch((error) => {
        clientPromise = null;
        throw error;
    });
    return clientPromise;
}

export function resetClient() {
    clientPromise = null;
    invalidateSessionCache();
    localRouteState = { mode: "direct", proxyUntil: 0 };
    const topWin = sameOriginTopWindow();
    try {
        if (topWin) {
            delete topWin.__lanmaoSupabaseHost;
            delete topWin.__lanmaoSupabaseRouteState;
        }
    } catch {}
}
