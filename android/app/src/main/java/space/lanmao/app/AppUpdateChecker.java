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
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

public final class AppUpdateChecker {
    public static final String LIVE_VERSION_URL = "https://lanmaospace-app.pages.dev/config/version.json";
    public static final String SITE_RELEASE_URL = "https://lanmaospace-app.pages.dev/lanmaospace-release.json";
    public static final String GITHUB_LATEST_RELEASE_URL = "https://api.github.com/repos/lanmaozdwyl/lanmaospace/releases/latest";
    public static final String DEFAULT_APK_DOWNLOAD_URL = AppUpdatePolicy.SITE_APK;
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
    private static WeakReference<MainActivity> manualRequester = new WeakReference<>(null);
    private static WeakReference<AlertDialog> activeDialogRef = new WeakReference<>(null);

    private AppUpdateChecker() {
    }

    public static String normalizeVersion(String raw) {
        return AppUpdatePolicy.normalizeVersion(raw);
    }

    public static int compareVersion(String a, String b) {
        return AppUpdatePolicy.compareVersion(a, b);
    }

    public static String getInstalledVersionName(Context context) {
        try {
            if (context == null) return "";
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return normalizeVersion(info != null ? info.versionName : null);
        } catch (Throwable ignored) {
            return "";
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
            channel.setDescription("有可下载的新版安卓安装包时提醒");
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
                if (now >= lastSuccess && now - lastSuccess < AUTO_CHECK_INTERVAL_MS) return;
                if (now >= lastAutoAttemptMs && now - lastAutoAttemptMs < AUTO_ATTEMPT_DEBOUNCE_MS) return;
            }

            // All entry points run on the activity thread. A tap during startup joins
            // the existing request and still receives a manual result.
            if (manual) manualRequester = new WeakReference<>(activity);
            if (!CHECKING.compareAndSet(false, true)) {
                if (manual) Toast.makeText(activity, "正在检查新版本，请稍候…", Toast.LENGTH_SHORT).show();
                return;
            }
            lastAutoAttemptMs = now;
            if (manual) Toast.makeText(activity, "正在检查新版本…", Toast.LENGTH_SHORT).show();
            Thread worker = new Thread(() -> {
                AppUpdatePolicy decision = null;
                try {
                    decision = fetchUpdateStatus(getInstalledVersionName(appCtx), readBundledWebVersion(appCtx));
                    if (decision.complete) {
                        prefs.edit().putLong(PREF_LAST_AUTO_CHECK_MS, System.currentTimeMillis()).apply();
                    }
                } catch (Throwable ignored) {
                    // Do not count a failed or partial check as a successful half-hour check.
                }
                final AppUpdatePolicy result = decision;
                activity.runOnUiThread(() -> {
                    CHECKING.set(false);
                    MainActivity requested = manualRequester.get();
                    manualRequester.clear();
                    MainActivity target = requested != null ? requested : activity;
                    if (target.isFinishing() || target.isDestroyed()) return;
                    if (result != null) handleUpdateResult(target, prefs, result, manual || requested != null);
                    else if (manual || requested != null) {
                        Toast.makeText(target, "检查更新失败，请确认网络连接后重试。", Toast.LENGTH_LONG).show();
                    }
                });
            }, "lanmao-update-checker");
            worker.setDaemon(true);
            worker.start();
        } catch (Throwable ignored) {
            CHECKING.set(false);
            manualRequester.clear();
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

    private static String cleanReleaseNotes(String raw) {
        if (raw == null) return "";
        String text = raw.replace("\r\n", "\n").trim();
        if (text.length() > 360) {
            text = text.substring(0, 357).trim() + "…";
        }
        return text;
    }

    private static AppUpdatePolicy fetchUpdateStatus(String installedVersion, String bundledWebVersion) {
        long now = System.currentTimeMillis();
        JSONObject live = fetchJson(LIVE_VERSION_URL + "?t=" + now, "application/json");
        JSONObject siteRelease = fetchJson(SITE_RELEASE_URL + "?t=" + now, "application/json");
        String version = "", url = "", notes = "";
        if (siteRelease != null) {
            String siteVer = normalizeVersion(siteRelease.optString("version", siteRelease.optString("tag", "")));
            String siteApk = siteRelease.optString("apkUrl", "").trim();
            long apkSize = siteRelease.optLong("apkSize", 0L);
            if (!siteVer.isEmpty() && apkSize > 0L && AppUpdatePolicy.isTrustedReleaseDownload(siteVer, siteApk)) {
                version = siteVer;
                url = siteApk;
                notes = cleanReleaseNotes(siteRelease.optString("notes", ""));
            }
        }
        if (version.isEmpty() || url.isEmpty()) {
            JSONObject release = fetchJson(GITHUB_LATEST_RELEASE_URL, "application/vnd.github+json");
            if (release != null && !release.optBoolean("draft") && !release.optBoolean("prerelease")) {
                String ghVersion = normalizeVersion(release.optString("tag_name", ""));
                String ghNotes = cleanReleaseNotes(release.optString("body", ""));
                JSONArray assets = release.optJSONArray("assets");
                for (int i = 0; assets != null && i < assets.length(); i++) {
                    JSONObject asset = assets.optJSONObject(i);
                    if (asset == null || !"lanmaospace.apk".equals(asset.optString("name"))
                            || !"uploaded".equals(asset.optString("state")) || asset.optLong("size") <= 0) continue;
                    String candidate = asset.optString("browser_download_url", "");
                    if (AppUpdatePolicy.isReleaseFile(ghVersion, candidate)) {
                        version = ghVersion;
                        url = DEFAULT_APK_DOWNLOAD_URL;
                        notes = ghNotes;
                        break;
                    }
                }
            }
        }
        if (live == null) live = new JSONObject();
        return new AppUpdatePolicy(installedVersion, bundledWebVersion,
                live.optString("webVersion", "").trim(), live.optString("androidMinVersion", ""),
                live.optString("androidLatestVersion", ""), live.optString("apkUrl", DEFAULT_APK_DOWNLOAD_URL).trim(),
                cleanReleaseNotes(live.optString("releaseNotes", "")), version, url, notes);
    }

    private static void handleUpdateResult(MainActivity activity, SharedPreferences prefs, AppUpdatePolicy result, boolean manual) {
        try {
            if (activity.isFinishing() || activity.isDestroyed()) return;

            if (!result.hasUpdate) {
                if (manual) Toast.makeText(activity, result.status, Toast.LENGTH_LONG).show();
                return;
            }

            if (!manual && !result.forceUpdate) {
                String ignored = prefs.getString(PREF_IGNORED_VERSION, "");
                if (!ignored.isEmpty() && ignored.equals(result.versionKey)) {
                    return;
                }
            }

            if (!manual) postUpdateNotification(activity, prefs, result, false);
            showUpdateDialog(activity, prefs, result, manual);
        } catch (Throwable ignored) {
        }
    }

    public static void postUpdateNotification(Context context, SharedPreferences prefs, AppUpdatePolicy result, boolean manual) {
        try {
            if (context == null || result == null || !result.hasUpdate) return;
            if (!manual && prefs != null) {
                String lastNotified = prefs.getString(PREF_LAST_NOTIFIED_VERSION, "");
                if (!lastNotified.isEmpty() && lastNotified.equals(result.versionKey)) {
                    return;
                }
            }

            ensureUpdateChannel(context);
            String title = "发现蓝昴空间新版本 v" + result.remoteApkVersion;
            String summary = "当前 v" + result.installedVersion + " → 最新 v" + result.remoteApkVersion + "，点击下载安装更新";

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

            String targetUrl = (result.downloadUrl != null && !result.downloadUrl.isEmpty())
                    ? result.downloadUrl : DEFAULT_APK_DOWNLOAD_URL;
            Intent downloadIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl));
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

    public static void showUpdateDialog(final MainActivity activity, final SharedPreferences prefs, final AppUpdatePolicy result, final boolean manual) {
        try {
            if (activity == null || activity.isFinishing() || activity.isDestroyed() || result == null || !result.hasUpdate) return;
            dismissDialog();

            String title = result.forceUpdate ? "需要升级到最新版本" : "发现新版本 v" + result.remoteApkVersion;
            StringBuilder msg = new StringBuilder();
            msg.append("当前版本：v").append(result.installedVersion);
            msg.append("\n最新版本：v").append(result.remoteApkVersion);
            if (!result.remoteWebVersion.isEmpty()) {
                msg.append("\n线上资源：").append(result.remoteWebVersion);
            }
            if (result.forceUpdate && !result.androidMinVersion.isEmpty()) {
                msg.append("\n最低兼容：v").append(result.androidMinVersion);
            }
            if (!result.releaseNotes.isEmpty()) {
                msg.append("\n\n更新内容：\n").append(result.releaseNotes);
            } else {
                msg.append("\n\n点击“立即更新”将通过国内直连地址下载最新签名安装包，直接覆盖安装即可保留本地书架与专注记录。");
            }

            int themeRes = activity.isCurrentDark()
                    ? android.R.style.Theme_Material_Dialog_Alert
                    : android.R.style.Theme_Material_Light_Dialog_Alert;

            AlertDialog.Builder builder = new AlertDialog.Builder(activity, themeRes)
                    .setTitle(title)
                    .setMessage(msg.toString())
                    .setPositiveButton("立即更新", (d, w) -> {
                        try {
                            String targetUrl = (result.downloadUrl != null && !result.downloadUrl.isEmpty())
                                    ? result.downloadUrl : DEFAULT_APK_DOWNLOAD_URL;
                            Intent viewIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl));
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
                            NotificationManager nm = (NotificationManager) activity.getSystemService(Context.NOTIFICATION_SERVICE);
                            if (nm != null) nm.cancel(UPDATE_NOTIFICATION_ID);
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
