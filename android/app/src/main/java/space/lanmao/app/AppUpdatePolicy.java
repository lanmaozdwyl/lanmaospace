package space.lanmao.app;

/** Match each APK version with its own published file, independently of the website rollout. */
final class AppUpdatePolicy {
    private static final String REPO = "https://github.com/lanmaozdwyl/lanmaospace/releases/download/";
    static final String SITE_APK = "https://lanmaospace-app.pages.dev/lanmaospace.apk";

    final String installedVersion;
    final String remoteWebVersion;
    final String androidMinVersion;
    final String remoteApkVersion;
    final String downloadUrl;
    final String releaseNotes;
    final boolean hasUpdate;
    final boolean forceUpdate;
    final boolean complete;
    final String versionKey;
    final String status;

    static String normalizeVersion(String value) {
        String version = value == null ? "" : value.trim();
        if (version.startsWith("v") || version.startsWith("V")) version = version.substring(1);
        return version.matches("[0-9]{1,9}(\\.[0-9]{1,9}){1,3}") ? version : "";
    }

    static int compareVersion(String a, String b) {
        String[] left = normalizeVersion(a).split("\\.");
        String[] right = normalizeVersion(b).split("\\.");
        for (int i = 0; i < Math.max(left.length, right.length); i++) {
            int x = i < left.length && !left[i].isEmpty() ? Integer.parseInt(left[i]) : 0;
            int y = i < right.length && !right[i].isEmpty() ? Integer.parseInt(right[i]) : 0;
            if (x != y) return x > y ? 1 : -1;
        }
        return 0;
    }

    static boolean isReleaseFile(String version, String url) {
        return !version.isEmpty() && (REPO + "v" + version + "/lanmaospace.apk").equals(url);
    }

    static boolean isTrustedReleaseDownload(String version, String url) {
        return !version.isEmpty() && (isReleaseFile(version, url) || SITE_APK.equals(url));
    }

    private static String webVersion(String value) {
        return value != null && value.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}(\\.[0-9]{1,9})?")
                ? value : "";
    }

    AppUpdatePolicy(String installed, String bundled, String web, String minimum,
                    String configVersion, String configUrl, String configNotes,
                    String releaseVersion, String releaseUrl, String releaseNotes) {
        installedVersion = normalizeVersion(installed);
        remoteWebVersion = webVersion(web);
        androidMinVersion = normalizeVersion(minimum);
        String config = normalizeVersion(configVersion);
        String release = normalizeVersion(releaseVersion);
        boolean published = isTrustedReleaseDownload(release, releaseUrl);
        boolean configured = !config.isEmpty() && (isReleaseFile(config, configUrl)
                || (SITE_APK.equals(configUrl) && published && config.equals(release)));
        boolean useConfig = configured && (!published || compareVersion(config, release) > 0);
        remoteApkVersion = useConfig ? config : published ? release : "";
        boolean minimumRequired = !androidMinVersion.isEmpty() && compareVersion(androidMinVersion, installedVersion) > 0;
        boolean eligible = !remoteApkVersion.isEmpty() && compareVersion(remoteApkVersion, androidMinVersion) >= 0;
        hasUpdate = !installedVersion.isEmpty() && eligible && compareVersion(remoteApkVersion, installedVersion) > 0;
        forceUpdate = minimumRequired && hasUpdate;
        versionKey = hasUpdate ? "apk:" + remoteApkVersion : "";
        downloadUrl = hasUpdate ? (useConfig ? configUrl : releaseUrl) : "";
        this.releaseNotes = hasUpdate ? (useConfig ? configNotes : releaseNotes) : "";

        // A web rollout may precede the APK by several minutes. Never send users back
        // to the already installed build, or block them behind a broken download.
        boolean newerWeb = !remoteWebVersion.isEmpty() && !webVersion(bundled).isEmpty()
                && compareVersion(remoteWebVersion.replace('-', '.'), bundled.replace('-', '.')) > 0;
        boolean pendingConfig = compareVersion(config, installedVersion) > 0 && !configured;
        complete = hasUpdate || (published && !installedVersion.isEmpty() && !minimumRequired && !newerWeb && !pendingConfig);
        if (hasUpdate) status = "";
        else if (installedVersion.isEmpty()) status = "无法读取当前安装版本，请稍后重试。";
        else if (minimumRequired) status = "需要 v" + androidMinVersion + " 或更高版本，暂未找到可用的安装包，请稍后重试。";
        else if (!published || pendingConfig) status = "暂时无法核实最新安装包，请检查网络后重试。";
        else if (newerWeb) status = "网页内容已更新，暂未发现更新的安卓安装包。";
        else status = "当前已是最新安卓版本（v" + installedVersion + "）";
    }
}
