package space.lanmao.app;

import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.widget.Toast;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

public final class AppUpdateChecker {
    public static final String LIVE_VERSION_URL = "https://lanmaospace-app.pages.dev/config/version.json";
    public static final String GITHUB_LATEST_RELEASE_URL = "https://api.github.com/repos/lanmaozdwyl/lanmaospace/releases/latest";
    public static final String DEFAULT_APK_DOWNLOAD_URL = "https://lanmaospace-app.pages.dev/lanmaospace.apk";
    public static final String CHANNEL_UPDATE = "lanmao_app_update";
    public static final int UPDATE_NOTIFICATION_ID = 4203;

    private static final String PREFS_NAME = "lanmao_app_update";
    private static final String PREF_LAST_AUTO_CHECK_MS = "last_auto_check_ms";
    private static final String PREF_IGNORED_VERSION = "ignored_version";
    private static final String PREF_LAST_NOTIFIED_VERSION = "last_notified_version";
    private static final long AUTO_CHECK_INTERVAL_MS = 30L * 60L * 1000L;
    private static final long AUTO_ATTEMPT_DEBOUNCE_MS = 15L * 1000L;
    private static final int HTTP_TIMEOUT_MS = 8000;
    private static final int MAX_BODY_BYTES = 256 * 1024;

    private static final AtomicBoolean CHECKING = new AtomicBoolean(false);
    private static volatile long lastAutoAttemptMs = 0L;
    private static WeakReference<AlertDialog> activeDialogRef = new WeakReference<>(null);

    private AppUpdateChecker() {
    }

    public static final class UpdateResult {
        public final boolean liveOk;
        public final boolean githubOk;
        public final String installedVersion;
        public final String bundledWebVersion;
        public final String remoteWebVersion;
        public final String androidMinVersion;
        public final String remoteApkVersion;
        public final String downloadUrl;
        public final String releaseNotes;
        public final boolean hasNewerApk;
        public final boolean hasNewerWeb;
        public final boolean forceUpdate;
        public final boolean hasUpdate;
        public final String versionKey;

        public UpdateResult(
                boolean liveOk,
                boolean githubOk,
                String installedVersion,
                String bundledWebVersion,
                String remoteWebVersion,
                String androidMinVersion,
                String remoteApkVersion,
                String downloadUrl,
                String releaseNotes,
                boolean hasNewerApk,
                boolean hasNewerWeb,
                boolean forceUpdate,
                boolean hasUpdate,
                String versionKey
        ) {
            this.liveOk = liveOk;
            this.githubOk = githubOk;
            this.installedVersion = installedVersion;
            this.bundledWebVersion = bundledWebVersion;
            this.remoteWebVersion = remoteWebVersion;
            this.androidMinVersion = androidMinVersion;
            this.remoteApkVersion = remoteApkVersion;
            this.downloadUrl = downloadUrl;
            this.releaseNotes = releaseNotes;
            this.hasNewerApk = hasNewerApk;
            this.hasNewerWeb = hasNewerWeb;
            this.forceUpdate = forceUpdate;
            this.hasUpdate = hasUpdate;
            this.versionKey = versionKey;
        }
    }

    public static String normalizeVersion(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        while (trimmed.startsWith("v") || trimmed.startsWith("V")) {
            trimmed = trimmed.substring(1).trim();
        }
        return trimmed;
    }

    private static List<Long> parseVersionParts(String version) {
        List<Long> parts = new ArrayList<>();
        String clean = normalizeVersion(version);
        if (clean.isEmpty()) return parts;
        StringBuilder current = new StringBuilder();
        for (int i = 0; i < clean.length(); i++) {
            char c = clean.charAt(i);
            if (c >= '0' && c <= '9') {
                current.append(c);
            } else if (current.length() > 0) {
                try {
                    parts.add(Long.parseLong(current.toString()));
                } catch (NumberFormatException ignored) {
                    parts.add(0L);
                }
                current.setLength(0);
            }
        }
        if (current.length() > 0) {
            try {
                parts.add(Long.parseLong(current.toString()));
            } catch (NumberFormatException ignored) {
                parts.add(0L);
            }
        }
        return parts;
    }

    public static int compareVersion(String v1, String v2) {
        List<Long> p1 = parseVersionParts(v1);
        List<Long> p2 = parseVersionParts(v2);
        int len = Math.max(p1.size(), p2.size());
        for (int i = 0; i < len; i++) {
            long n1 = i < p1.size() ? p1.get(i) : 0L;
            long n2 = i < p2.size() ? p2.get(i) : 0L;
            if (n1 != n2) return n1 > n2 ? 1 : -1;
        }
        return 0;
    }

    public static String getInstalledVersionName(Context context) {
        try {
            if (context == null) return "1.3.0";
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            String name = normalizeVersion(info != null ? info.versionName : null);
            return name.isEmpty() ? "1.3.0" : name;
        } catch (Throwable ignored) {
            return "1.3.0";
        }
    }

    public static String readBundledWebVersion(Context context) {
        if (context == null) return "";
        try (InputStream in = context.getAssets().open("web/config/version.json");
             BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line).append('\n');
            }
            JSONObject obj = new JSONObject(sb.toString());
            return obj.optString("webVersion", "").trim();
        } catch (Throwable ignored) {
            return "";
        }
    }

    public static void ensureUpdateChannel(Context context) {
        try {
            if (Build.VERSION.SDK_INT < 26 || context == null) return;
            NotificationManager nm = context.getSystemService(NotificationManager.class);
            if (nm == null) return;
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_UPDATE,
                    "应用版本更新提醒",
                    NotificationManager.IMPORTANCE_DEFAULT
            );
            channel.setDescription("有新版本安装包或网页资源发布时推送更新通知");
            nm.createNotificationChannel(channel);
        } catch (Throwable ignored) {
        }
    }

    public static void dismissDialog() {
        try {
            AlertDialog dialog = activeDialogRef.get();
            if (dialog != null && dialog.isShowing()) {
                dialog.dismiss();
            }
            activeDialogRef.clear();
        } catch (Throwable ignored) {
        }
    }

    public static void checkForUpdates(final MainActivity activity, final boolean manual) {
        if (activity == null) return;
        try {
            final Context appCtx = activity.getApplicationContext();
            final SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            long now = System.currentTimeMillis();

            if (!manual) {
                long lastSuccess = prefs.getLong(PREF_LAST_AUTO_CHECK_MS, 0L);
                if (now - lastSuccess < AUTO_CHECK_INTERVAL_MS) return;
                if (now - lastAutoAttemptMs < AUTO_ATTEMPT_DEBOUNCE_MS) return;
            }

            if (!CHECKING.compareAndSet(false, true)) {
                if (manual) {
                    activity.runOnUiThread(() -> {
                        try {
                            Toast.makeText(activity, "正在检查新版本，请稍候…", Toast.LENGTH_SHORT).show();
                        } catch (Throwable ignored) {
                        }
                    });
                }
                return;
            }

            if (!manual) {
                lastAutoAttemptMs = now;
            } else {
                activity.runOnUiThread(() -> {
                    try {
                        Toast.makeText(activity, "正在检查新版本…", Toast.LENGTH_SHORT).show();
                    } catch (Throwable ignored) {
                    }
                });
            }

            final String installedVersion = getInstalledVersionName(appCtx);
            final String bundledWebVersion = readBundledWebVersion(appCtx);

            Thread worker = new Thread(() -> {
                try {
                    UpdateResult result = fetchUpdateStatus(installedVersion, bundledWebVersion);
                    if (!manual && (result.liveOk || result.githubOk)) {
                        prefs.edit().putLong(PREF_LAST_AUTO_CHECK_MS, System.currentTimeMillis()).apply();
                    }
                    activity.runOnUiThread(() -> handleUpdateResult(activity, prefs, result, manual));
                } catch (Throwable ignored) {
                    if (manual) {
                        activity.runOnUiThread(() -> {
                            try {
                                if (!activity.isFinishing() && !activity.isDestroyed()) {
                                    Toast.makeText(activity, "检查更新失败，请确认网络连接后重试。", Toast.LENGTH_LONG).show();
                                }
                            } catch (Throwable ignored2) {
                            }
                        });
                    }
                } finally {
                    CHECKING.set(false);
                }
            }, "lanmao-update-checker");
            worker.setDaemon(true);
            worker.start();
        } catch (Throwable ignored) {
            CHECKING.set(false);
        }
    }

    private static JSONObject fetchJson(String urlString, String acceptHeader) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlString);
            if (!"https".equals(url.getProtocol())) return null;
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(HTTP_TIMEOUT_MS);
            conn.setReadTimeout(HTTP_TIMEOUT_MS);
            conn.setRequestMethod("GET");
            conn.setUseCaches(false);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "LanmaoAndroidApp/1.3");
            conn.setRequestProperty("Cache-Control", "no-cache");
            if (acceptHeader != null && !acceptHeader.isEmpty()) {
                conn.setRequestProperty("Accept", acceptHeader);
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;

            try (InputStream in = conn.getInputStream();
                 BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                StringBuilder sb = new StringBuilder();
                char[] buf = new char[2048];
                int n;
                int total = 0;
                while ((n = reader.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_BODY_BYTES) return null;
                    sb.append(buf, 0, n);
                }
                return new JSONObject(sb.toString());
            }
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static String safeHttpsUrl(String candidate) {
        if (candidate == null) return "";
        String trimmed = candidate.trim();
        if (trimmed.isEmpty()) return "";
        try {
            Uri uri = Uri.parse(trimmed);
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && !uri.getHost().isEmpty()) {
                return trimmed;
            }
        } catch (Throwable ignored) {
        }
        return "";
    }

    private static String cleanReleaseNotes(String raw) {
        if (raw == null) return "";
        String text = raw.replace("\r\n", "\n").trim();
        if (text.length() > 360) {
            text = text.substring(0, 357).trim() + "…";
        }
        return text;
    }

    private static UpdateResult fetchUpdateStatus(String installedVersion, String bundledWebVersion) {
        String liveUrl = LIVE_VERSION_URL + "?t=" + System.currentTimeMillis();
        JSONObject liveJson = fetchJson(liveUrl, "application/json");
        JSONObject ghJson = fetchJson(GITHUB_LATEST_RELEASE_URL, "application/vnd.github+json");

        boolean liveOk = liveJson != null;
        boolean githubOk = ghJson != null;

        String remoteWebVersion = liveOk ? liveJson.optString("webVersion", "").trim() : "";
        String androidMinVersion = liveOk ? normalizeVersion(liveJson.optString("androidMinVersion", "")) : "";
        String configApkVersion = liveOk ? normalizeVersion(liveJson.optString("androidLatestVersion", "")) : "";
        String configApkUrl = liveOk ? safeHttpsUrl(liveJson.optString("apkUrl", "")) : "";
        String configNotes = liveOk ? cleanReleaseNotes(liveJson.optString("releaseNotes", "")) : "";

        String ghVersion = githubOk ? normalizeVersion(ghJson.optString("tag_name", "")) : "";
        String ghNotes = githubOk ? cleanReleaseNotes(ghJson.optString("body", "")) : "";
        String ghApkUrl = "";
        if (githubOk) {
            JSONArray assets = ghJson.optJSONArray("assets");
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject asset = assets.optJSONObject(i);
                    if (asset == null) continue;
                    String name = asset.optString("name", "");
                    if (name.endsWith(".apk")) {
                        ghApkUrl = safeHttpsUrl(asset.optString("browser_download_url", ""));
                        if (!ghApkUrl.isEmpty()) break;
                    }
                }
            }
        }

        String remoteApkVersion = configApkVersion;
        if (!ghVersion.isEmpty() && (remoteApkVersion.isEmpty() || compareVersion(ghVersion, remoteApkVersion) > 0)) {
            remoteApkVersion = ghVersion;
        }

        String downloadUrl = !configApkUrl.isEmpty()
                ? configApkUrl
                : (!ghApkUrl.isEmpty() ? ghApkUrl : DEFAULT_APK_DOWNLOAD_URL);
        String releaseNotes = !configNotes.isEmpty() ? configNotes : ghNotes;

        boolean hasNewerApk = !remoteApkVersion.isEmpty() && compareVersion(remoteApkVersion, installedVersion) > 0;
        boolean forceUpdate = !androidMinVersion.isEmpty() && compareVersion(androidMinVersion, installedVersion) > 0;
        boolean hasNewerWeb = !remoteWebVersion.isEmpty()
                && !bundledWebVersion.isEmpty()
                && !remoteWebVersion.equals(bundledWebVersion)
                && compareVersion(remoteWebVersion, bundledWebVersion) > 0;

        boolean hasUpdate = hasNewerApk || forceUpdate || hasNewerWeb;
        String versionKey = hasNewerApk && !remoteApkVersion.isEmpty()
                ? ("apk:" + remoteApkVersion)
                : ("web:" + remoteWebVersion);

        return new UpdateResult(
                liveOk,
                githubOk,
                installedVersion,
                bundledWebVersion,
                remoteWebVersion,
                androidMinVersion,
                remoteApkVersion,
                downloadUrl,
                releaseNotes,
                hasNewerApk,
                hasNewerWeb,
                forceUpdate,
                hasUpdate,
                versionKey
        );
    }

    private static void handleUpdateResult(MainActivity activity, SharedPreferences prefs, UpdateResult result, boolean manual) {
        try {
            if (activity.isFinishing() || activity.isDestroyed()) return;

            if (!result.hasUpdate) {
                if (manual) {
                    if (!result.liveOk && !result.githubOk) {
                        Toast.makeText(activity, "检查更新失败，请确认网络连接后重试。", Toast.LENGTH_LONG).show();
                    } else {
                        Toast.makeText(activity, "当前已是最新版本（v" + result.installedVersion + "）", Toast.LENGTH_SHORT).show();
                    }
                }
                return;
            }

            if (!manual && !result.forceUpdate) {
                String ignored = prefs.getString(PREF_IGNORED_VERSION, "");
                if (!ignored.isEmpty() && ignored.equals(result.versionKey)) {
                    return;
                }
            }

            postUpdateNotification(activity, prefs, result, manual);
            showUpdateDialog(activity, prefs, result, manual);
        } catch (Throwable ignored) {
        }
    }

    public static void postUpdateNotification(Context context, SharedPreferences prefs, UpdateResult result, boolean manual) {
        try {
            if (context == null || result == null || !result.hasUpdate) return;
            if (!manual && prefs != null) {
                String lastNotified = prefs.getString(PREF_LAST_NOTIFIED_VERSION, "");
                if (!lastNotified.isEmpty() && lastNotified.equals(result.versionKey)) {
                    return;
                }
            }

            ensureUpdateChannel(context);
            String title = result.hasNewerApk && !result.remoteApkVersion.isEmpty()
                    ? "发现蓝昴空间新版本 v" + result.remoteApkVersion
                    : "发现蓝昴空间内容更新";
            String summary = result.hasNewerApk && !result.remoteApkVersion.isEmpty()
                    ? "当前 v" + result.installedVersion + " → 最新 v" + result.remoteApkVersion + "，点击下载安装更新"
                    : "线上资源已更新至 " + result.remoteWebVersion + "，点击下载最新安装包";

            Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(context, CHANNEL_UPDATE)
                    : new Notification.Builder(context);

            builder.setSmallIcon(R.drawable.ic_stat_lanmao)
                    .setContentTitle(title)
                    .setContentText(summary)
                    .setAutoCancel(true)
                    .setWhen(System.currentTimeMillis())
                    .setVisibility(Notification.VISIBILITY_PUBLIC);

            if (!result.releaseNotes.isEmpty()) {
                builder.setStyle(new Notification.BigTextStyle().bigText(summary + "\n" + result.releaseNotes));
            }

            if (Build.VERSION.SDK_INT < 26) {
                @SuppressWarnings("deprecation")
                int pri = Notification.PRIORITY_DEFAULT;
                builder.setPriority(pri);
            }

            Intent downloadIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(result.downloadUrl));
            downloadIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            builder.setContentIntent(PendingIntent.getActivity(context, UPDATE_NOTIFICATION_ID, downloadIntent, flags));

            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(UPDATE_NOTIFICATION_ID, builder.build());
                if (prefs != null && result.versionKey != null && !result.versionKey.isEmpty()) {
                    prefs.edit().putString(PREF_LAST_NOTIFIED_VERSION, result.versionKey).apply();
                }
            }
        } catch (Throwable ignored) {
        }
    }

    public static void showUpdateDialog(final MainActivity activity, final SharedPreferences prefs, final UpdateResult result, final boolean manual) {
        try {
            if (activity == null || activity.isFinishing() || activity.isDestroyed() || result == null) return;
            dismissDialog();

            String title;
            if (result.forceUpdate) {
                title = "需要升级到最新版本";
            } else if (result.hasNewerApk && !result.remoteApkVersion.isEmpty()) {
                title = "发现新版本 v" + result.remoteApkVersion;
            } else {
                title = "发现蓝昴空间更新";
            }

            StringBuilder msg = new StringBuilder();
            msg.append("当前版本：v").append(result.installedVersion);
            if (result.hasNewerApk && !result.remoteApkVersion.isEmpty()) {
                msg.append("\n最新版本：v").append(result.remoteApkVersion);
            }
            if (!result.remoteWebVersion.isEmpty()) {
                msg.append("\n线上资源：").append(result.remoteWebVersion);
            }
            if (result.forceUpdate && !result.androidMinVersion.isEmpty()) {
                msg.append("\n最低兼容：v").append(result.androidMinVersion);
            }
            if (!result.releaseNotes.isEmpty()) {
                msg.append("\n\n更新内容：\n").append(result.releaseNotes);
            } else {
                msg.append("\n\n点击“立即更新”将打开浏览器下载最新签名安装包，直接覆盖安装即可保留本地书架与专注记录。");
            }

            int themeRes = activity.isCurrentDark()
                    ? android.R.style.Theme_Material_Dialog_Alert
                    : android.R.style.Theme_Material_Light_Dialog_Alert;

            AlertDialog.Builder builder = new AlertDialog.Builder(activity, themeRes)
                    .setTitle(title)
                    .setMessage(msg.toString())
                    .setPositiveButton("立即更新", (d, w) -> {
                        try {
                            Intent viewIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(result.downloadUrl));
                            activity.startActivity(viewIntent);
                        } catch (Throwable e) {
                            try {
                                Toast.makeText(activity, "无法打开下载链接，请访问官网下载页。", Toast.LENGTH_LONG).show();
                            } catch (Throwable ignored) {
                            }
                        }
                    });

            if (!result.forceUpdate) {
                builder.setNegativeButton("稍后提醒", null);
                if (!manual && prefs != null && result.versionKey != null && !result.versionKey.isEmpty()) {
                    builder.setNeutralButton("忽略此版本", (d, w) -> {
                        try {
                            prefs.edit().putString(PREF_IGNORED_VERSION, result.versionKey).apply();
                        } catch (Throwable ignored) {
                        }
                    });
                }
            } else {
                builder.setCancelable(false);
            }

            AlertDialog dialog = builder.create();
            activeDialogRef = new WeakReference<>(dialog);
            dialog.show();
        } catch (Throwable ignored) {
        }
    }
}
