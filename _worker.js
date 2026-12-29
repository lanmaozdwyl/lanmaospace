// Supabase 与安装包发布反向代理（Cloudflare Pages 高级模式 _worker.js）
// 路由规则：
//   /lanmaospace.apk          -> 流式反代最新 GitHub Release APK（国内免跳转直下）
//   /lanmaospace.apk.sha256   -> 流式反代对应 SHA-256 校验文件
//   /lanmaospace-release.json -> 流式反代最新发行版元数据 JSON（国内应用内更新检测）
//   /sbproxy/rest/v1/*      -> 转发表格数据接口，权限仍由 Supabase RLS 决定
//   /sbproxy/storage/v1/*   -> 转发存储接口（头像等）
//   其余 /sbproxy/*         -> 一律 403，包括 /auth/v1 和 /realtime/v1
//   非上述路径              -> 正常返回网站静态文件
//
// 为什么不再原样透传：代理只校验"有没有带 apikey"，而 anon key 本来就印在前端里，
// 任何人都能拿来通过。放行 /auth/v1 等于用本站域名开放了密码撞库（token）、
// 邮箱验证码爆破（verify）和找回密码轰炸（recover）；更要命的是 Cloudflare 会替
// 请求方掩掉源 IP，Supabase 侧看到的全是节点地址，自带的 IP 频率限制直接失效。
// 因此这里改成按路径白名单转发，把鉴权类接口彻底挡在代理之外。
//
// Origin 校验只用来拦住浏览器发起的跨站滥用（脚本会自动带 Origin），
// curl 之类可以自己填头，所以它不是鉴权手段，真正的边界是白名单路径 + RLS。
// 换绑自定义域名时必须同时改三处，漏一处就会静默失效（不报错，只是不再走代理）：
//   1) 这里的 ALLOWED_ORIGINS
//   2) lib/supabase-client.js 的 PROXY_ORIGIN（客户端用它判断"本站是否带 worker 代理"）
//   3) tests/site-config-consistency.test.mjs 里登记的 PRODUCTION_ORIGIN
// 该测试会核对前两处，漏改直接红。
const UPSTREAM = "https://kyhhzaftsyakibdisiqj.supabase.co";
const ALLOWED_PATH_ROOTS = ["/rest/v1", "/storage/v1"];
const ALLOWED_ORIGINS = ["https://lanmaospace-app.pages.dev"];
const RELEASE_ASSET_BASE = "https://github.com/lanmaozdwyl/lanmaospace/releases/latest/download";
const RELEASE_ASSETS = {
    "/lanmaospace.apk": {
        upstream: `${RELEASE_ASSET_BASE}/lanmaospace.apk`,
        contentType: "application/vnd.android.package-archive",
        disposition: 'attachment; filename="lanmaospace.apk"',
        cacheControl: "public, max-age=300",
    },
    "/lanmaospace.apk.sha256": {
        upstream: `${RELEASE_ASSET_BASE}/lanmaospace.apk.sha256`,
        contentType: "text/plain; charset=utf-8",
        disposition: 'inline; filename="lanmaospace.apk.sha256"',
        cacheControl: "public, max-age=300",
    },
    "/lanmaospace-release.json": {
        upstream: `${RELEASE_ASSET_BASE}/lanmaospace-release.json`,
        contentType: "application/json; charset=utf-8",
        disposition: 'inline; filename="lanmaospace-release.json"',
        cacheControl: "public, max-age=180",
    },
};
const RELEASE_PASSTHROUGH_HEADERS = ["range", "if-none-match", "if-modified-since"];
const ALLOWED_ASSET_STATUSES = new Set([200, 206, 304, 416]);
// 转发前删掉的请求头：Cookie 会把访问者的站内凭据捎到上游，
// Host 与 CF-* 是本站节点的连接信息，对上游没有意义。
const STRIPPED_HEADERS = [
    "cookie", "host", "origin", "referer",
    "cf-connecting-ip", "cf-ipcountry", "cf-ray", "cf-visitor",
    "x-forwarded-for", "x-forwarded-proto",
];

function isAllowedPath(path) {
    return ALLOWED_PATH_ROOTS.some(root => path === root || path.startsWith(`${root}/`));
}

function assetErrorResponse(status, message, extraHeaders = {}) {
    return new Response(message, {
        status,
        headers: {
            "cache-control": "no-store",
            "content-type": "text/plain; charset=utf-8",
            "x-content-type-options": "nosniff",
            ...extraHeaders,
        },
    });
}

async function proxyReleaseAsset(request, asset) {
    if (request.method !== "GET" && request.method !== "HEAD") {
        return assetErrorResponse(405, "method not allowed", { allow: "GET, HEAD" });
    }

    const reqHeaders = new Headers({
        "user-agent": "LanmaoSpace-Pages-Proxy/1.0",
    });
    for (const name of RELEASE_PASSTHROUGH_HEADERS) {
        const value = request.headers.get(name);
        if (value) reqHeaders.set(name, value);
    }

    let upstream;
    try {
        upstream = await fetch(new Request(asset.upstream, {
            method: request.method,
            headers: reqHeaders,
            redirect: "follow",
        }));
    } catch {
        return assetErrorResponse(502, "upstream unavailable");
    }

    if (!ALLOWED_ASSET_STATUSES.has(upstream.status)) {
        upstream.body?.cancel?.().catch(() => {});
        return assetErrorResponse(502, "upstream unavailable");
    }

    const headers = new Headers({
        "content-type": asset.contentType,
        "content-disposition": asset.disposition,
        "cache-control": upstream.status === 416 ? "no-store" : asset.cacheControl,
        "x-content-type-options": "nosniff",
        "strict-transport-security": "max-age=31536000; includeSubDomains; preload",
        "referrer-policy": "strict-origin-when-cross-origin",
        "x-frame-options": "SAMEORIGIN",
    });
    for (const name of ["etag", "last-modified", "accept-ranges", "content-range"]) {
        const value = upstream.headers.get(name);
        if (value) headers.set(name, value);
    }
    const contentLength = upstream.headers.get("content-length");
    if (contentLength && !upstream.headers.has("content-encoding")) {
        headers.set("content-length", contentLength);
    }

    let body = upstream.body;
    if (request.method === "HEAD" || upstream.status === 304 || upstream.status === 416) {
        upstream.body?.cancel?.().catch(() => {});
        body = null;
    }
    return new Response(body, {
        status: upstream.status,
        headers,
    });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (Object.hasOwn(RELEASE_ASSETS, url.pathname)) {
            return proxyReleaseAsset(request, RELEASE_ASSETS[url.pathname]);
        }
        if (url.pathname !== "/sbproxy" && !url.pathname.startsWith("/sbproxy/")) {
            return env.ASSETS.fetch(request);
        }

        const path = url.pathname.slice("/sbproxy".length);
        if (!isAllowedPath(path)) {
            return new Response("forbidden path", { status: 403 });
        }

        const origin = request.headers.get("origin");
        if (origin && !ALLOWED_ORIGINS.includes(origin)) {
            return new Response("forbidden origin", { status: 403 });
        }

        if (!request.headers.get("apikey") && !request.headers.get("authorization")) {
            return new Response("missing api key", { status: 403 });
        }

        const headers = new Headers(request.headers);
        for (const name of STRIPPED_HEADERS) headers.delete(name);

        const withBody = request.method !== "GET" && request.method !== "HEAD";
        const upstream = await fetch(new Request(UPSTREAM + path + url.search, {
            method: request.method,
            headers,
            body: withBody ? request.body : undefined,
            redirect: "manual",
        }));
        // _headers 只作用于静态资源，代理响应是这个 worker 亲手造的对象，谁也管不到它。
        // 这里不沿用上游的默认值：万一哪天响应带上了可缓存的 Cache-Control，
        // Cloudflare 就会把某个用户的行数据缓在边缘节点，回给后面所有访问的人。
        const forwarded = new Headers(upstream.headers);
        forwarded.set("cache-control", "no-store");
        // 取回来的 body 已经解压过了，再挂着头上的 content-encoding/length 就是把
        // 长度和编码说谎给下一跳。去掉之后按 chunked 走，谁也不会拿到截断的响应。
        forwarded.delete("content-encoding");
        forwarded.delete("content-length");
        return new Response(upstream.body, {
            status: upstream.status,
            statusText: upstream.statusText,
            headers: forwarded,
        });
    },
};
