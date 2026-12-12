// Lanmao Space 共享 Supabase 客户端初始化模块。
// 全站同源保活框架只创建一次客户端实例，避免重复配置校验、SDK 初始化与重复 getSession()。
// SDK 自托管在 lib/vendor，CSP 的 script-src 因此收紧到只剩 'self'。
// 国内线路优先直连，只有确认只读的请求可在超时/断连后重试，写入不能静默重放。
// /auth 与 /realtime 始终保持直连，严守 _worker.js 安全边界。

import {sameOriginTopWindow} from "./core/lifecycle.mjs";
import {
    bindAuthInvalidationOnce,
    getCachedSession as coreGetCachedSession,
    invalidateSessionCache,
} from "./core/session-store.mjs";

const SUPABASE_SDK_URL = "/lib/vendor/supabase-js-2.39.0.mjs";
const PROXY_ALLOWED_ROOTS = ["/rest/v1", "/storage/v1"];
const DEFAULT_DIRECT_TIMEOUT_MS = 6000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 120000;
const PROXY_ORIGIN = "https://lanmaospace-app.pages.dev";
const READ_ONLY_RPC = new Set([
    "ambient_track_quota", "lanmao_schema_status", "owner_guestbook_list",
    "guestbook_like_state", "guestbook_public_list", "member_spaces",
    "my_space_blocks", "search_member_spaces", "owner_space_reports",
]);
const DEFAULT_PROXY_COOLDOWN_MS = 5 * 60 * 1000;

let clientPromise = null;
let localRouteState = { mode: "direct", proxyUntil: 0 };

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

function canRetryRead(meta, pathname) {
    if (meta.method === "GET" || meta.method === "HEAD") return true;
    // Supabase RPC 即使只读也会用 POST。仅接受已核对的查询名称和可重发的 JSON，
    // 其余一律只发一次，包括上传、删除和所有新增的未知 RPC。
    if (meta.method !== "POST" || meta.isReq || (meta.body != null && typeof meta.body !== "string")) return false;
    const prefix = "/rest/v1/rpc/";
    return pathname.startsWith(prefix) && READ_ONLY_RPC.has(pathname.slice(prefix.length));
}

function isUpload(meta, path) {
    if (meta.method === "GET" || meta.method === "HEAD") return false;
    if (path.startsWith("/storage/v1/object/") && ["POST", "PUT"].includes(meta.method)) return true;
    const body = meta.body;
    return Object.prototype.toString.call(body) === "[object FormData]" ||
        (body?.size ?? body?.byteLength ?? body?.length ?? 0) > 256 * 1024;
}

function proxyUnavailable(res) {
    return res?.status >= 500 || /^text\/html\b/i.test(res?.headers?.get?.("content-type") || "");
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
    // 使用方正在等待这个超时。Node 22 中 unref 会让无其他句柄的进程提前退出。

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
    // 只有正式站配置了 _worker.js。旧域名、预览页和本地静态站不能当成代理。
    const canUseProxyOrigin = proxyOrigin === PROXY_ORIGIN && proxyOrigin !== baseOrigin;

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

        const retryable = canRetryRead(meta, targetUrl.pathname);
        const proxyUrl = `${proxyOrigin}/sbproxy${targetUrl.pathname}${targetUrl.search}`;
        const activeTimeout = isUpload(meta, targetUrl.pathname)
            ? uploadTimeoutMs : retryable ? timeoutMs : Math.max(timeoutMs, 30000);
        const callDirect = () => fetchWithTimeout(fetchImpl, input, init, activeTimeout, meta.signal);
        const callProxy = () => {
            // 带正文的 Request 不能仅拷贝头和方法，保留 init 中的覆盖项。
            const proxied = meta.isReq ? new Request(proxyUrl, input) : proxyUrl;
            return fetchWithTimeout(fetchImpl, proxied, init, activeTimeout, meta.signal);
        };

        if (routeState.mode === "proxy" && now() < routeState.proxyUntil) {
            try {
                const response = await callProxy();
                if (!proxyUnavailable(response)) return response;
                routeState.mode = "direct";
                routeState.proxyUntil = 0;
                if (!retryable) return response;
                response.body?.cancel?.().catch(() => {});
            } catch (error) {
                if (!isNetworkOrTimeoutError(error, Boolean(meta.signal?.aborted))) throw error;
                routeState.mode = "direct";
                routeState.proxyUntil = 0;
                if (!retryable) throw error;
            }
            return callDirect();
        }

        routeState.mode = "direct";
        try {
            return await callDirect();
        } catch (error) {
            if (!retryable || !isNetworkOrTimeoutError(error, Boolean(meta.signal?.aborted))) throw error;
            const response = await callProxy();
            if (proxyUnavailable(response)) {
                response.body?.cancel?.().catch(() => {});
                throw error;
            }
            routeState.mode = "proxy";
            routeState.proxyUntil = now() + proxyCooldownMs;
            return response;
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

export { invalidateSessionCache };

export function getCachedSession(options = {}) {
    return coreGetCachedSession({
        ...options,
        getClient: options.getClient || getSupabase,
    });
}

export async function getSupabase() {
    if (clientPromise) return clientPromise;
    clientPromise = (async () => {
        const config = window.LANMAO_MEMO_CONFIG;
        if (!validateConfig(config)) {
            throw new Error(getConfigError());
        }

        const topWin = sameOriginTopWindow();
        if (topWin && topWin !== window && typeof topWin.__lanmaoGetSupabase === "function" &&
            topWin.LANMAO_MEMO_CONFIG?.url === config.url && topWin.LANMAO_MEMO_CONFIG?.anonKey === config.anonKey) {
            return topWin.__lanmaoGetSupabase();
        }
        const shared = topWin?.__lanmaoSupabaseHost;
        if (shared && shared.url === config.url && shared.anonKey === config.anonKey) {
            if (shared.client) return shared.client;
            if (shared.pending) return shared.pending;
        }

        // 在 import 前先登记创建任务，避免多个同源框架同时初始化 SDK。
        const host = {url: config.url, anonKey: config.anonKey};
        host.pending = import(SUPABASE_SDK_URL).then(({createClient}) => {
            const smartFetch = createSmartSupabaseFetch({
                baseUrl: config.url,
                proxyOrigin: globalThis.window?.location?.origin,
                routeState: getSharedRouteState(),
            });
            host.client = createClient(config.url, config.anonKey, {global: {fetch: smartFetch}});
            bindAuthInvalidationOnce(host.client);
            return host.client;
        }).catch(error => {
            if (topWin?.__lanmaoSupabaseHost === host) delete topWin.__lanmaoSupabaseHost;
            throw error;
        });
        if (topWin) topWin.__lanmaoSupabaseHost = host;
        return host.pending;
    })().catch((error) => {
        clientPromise = null;
        throw error;
    });
    return clientPromise;
}

// 由长期存在的顶层页面持有 SDK，切走或销毁子框架后请求仍然可用。
if (typeof window !== "undefined" && sameOriginTopWindow() === window) {
    window.__lanmaoGetSupabase = getSupabase;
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
