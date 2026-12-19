package space.lanmao.app;

import android.content.Context;
import android.content.res.AssetManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public class OfflineAssetResolver {
    private static final String ALLOWED_HOST = "lanmaospace-app.pages.dev";
    private final Context context;
    private final AssetManager assets;

    public OfflineAssetResolver(Context context) {
        this.context = context.getApplicationContext();
        this.assets = this.context.getAssets();
    }

    public boolean isOnline() {
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            if (Build.VERSION.SDK_INT >= 23) {
                Network active = cm.getActiveNetwork();
                if (active == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            }
            @SuppressWarnings("deprecation")
            android.net.NetworkInfo info = cm.getActiveNetworkInfo();
            return info != null && info.isConnected();
        } catch (Throwable ignored) {
            return true;
        }
    }

    public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
        try {
            if (request == null || request.getUrl() == null) return null;
            String method = request.getMethod();
            if (method != null && !"GET".equalsIgnoreCase(method)) return null;

            Uri u = request.getUrl();
            if (!"https".equals(u.getScheme()) || !ALLOWED_HOST.equals(u.getHost())
                    || (u.getPort() != -1 && u.getPort() != 443)) {
                return null;
            }

            Map<String, String> reqHeaders = request.getRequestHeaders();
            if (reqHeaders != null) {
                for (String key : reqHeaders.keySet()) {
                    if ("range".equalsIgnoreCase(key)) return null;
                }
            }

            String path = u.getPath();
            if (path == null || path.isEmpty()) path = "/";
            if (path.contains("..") || path.contains("\\")) return null;
            if ("/sbproxy".equals(path) || path.startsWith("/sbproxy/")) return null;

            // Avoid a ConnectivityManager round trip for every bundled script, image and font.
            boolean requiresNetwork = isOnlineOnlyRoute(path);
            if (requiresNetwork && !isOnline()) {
                return openAsset("web/offline.html");
            }

            // Local-first bundled web & audio assets: zero network wait for pages, scripts, styles, and soundscapes.
            String assetPath = mapBundledAsset(path);
            WebResourceResponse response = openAsset(assetPath);
            if (response != null) return response;

            if (!requiresNetwork && request.isForMainFrame() && !isOnline()) {
                return openAsset("web/offline.html");
            }
            return null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private String mapBundledAsset(String path) {
        if ("/".equals(path) || "/index".equals(path)) return "web/index.html";
        if ("/study".equals(path) || "/study/".equals(path)) return "web/study/index.html";
        if ("/tools".equals(path) || "/tools/".equals(path)) return "web/tools/index.html";
        if ("/desk".equals(path)) return "web/desk.html";
        if ("/reader".equals(path)) return "web/reader.html";
        if ("/space".equals(path)) return "web/space.html";
        if ("/login".equals(path)) return "web/login.html";
        if ("/memo".equals(path)) return "web/memo.html";
        if ("/account".equals(path)) return "web/account.html";
        if ("/profile".equals(path)) return "web/profile.html";
        if ("/offline".equals(path)) return "web/offline.html";
        if ("/404".equals(path)) return "web/404.html";
        if (path.endsWith("/")) return "web" + path + "index.html";
        return "web" + path;
    }

    private boolean isOnlineOnlyRoute(String path) {
        return "/login".equals(path) || "/login.html".equals(path)
                || "/memo".equals(path) || "/memo.html".equals(path)
                || "/account".equals(path) || "/account.html".equals(path)
                || "/profile".equals(path) || "/profile.html".equals(path);
    }

    private WebResourceResponse openAsset(String assetPath) {
        try {
            InputStream stream = assets.open(assetPath);
            String lower = assetPath.toLowerCase(Locale.ROOT);
            String mime = mimeType(lower);
            String encoding = charsetFor(lower);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
        } catch (IOException ignored) {
            return null;
        }
    }

    private static String mimeType(String lower) {
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".md")) return "text/markdown";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        return "application/octet-stream";
    }

    private static String charsetFor(String lower) {
        if (lower.endsWith(".html") || lower.endsWith(".css")
                || lower.endsWith(".js") || lower.endsWith(".mjs")
                || lower.endsWith(".json") || lower.endsWith(".webmanifest")
                || lower.endsWith(".svg") || lower.endsWith(".txt")
                || lower.endsWith(".md")) {
            return "UTF-8";
        }
        return null;
    }
}
