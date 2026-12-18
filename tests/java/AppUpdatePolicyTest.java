package space.lanmao.app;

public final class AppUpdatePolicyTest {
    private static final String WEB = "2026-12-13.4";
    private static String link(String v) {
        return "https://github.com/lanmaozdwyl/lanmaospace/releases/download/v" + v + "/lanmaospace.apk";
    }

    private static AppUpdatePolicy check(String web, String min, String version, String url) {
        return new AppUpdatePolicy("1.3.27", WEB, web, min, "", "", "", version, url, "published");
    }

    public static void main(String[] args) {
        assert AppUpdatePolicy.compareVersion("v1.3.10", "1.3.9") > 0;
        assert AppUpdatePolicy.compareVersion("1.3", "1.3.0") == 0;
        assert AppUpdatePolicy.compareVersion("1.4", "1.3.100") > 0;
        for (String bad : new String[] {"", "nightly", "1.3.30-preview", "1..3", "v1.3.99999999999999999"}) {
            assert AppUpdatePolicy.normalizeVersion(bad).isEmpty();
        }

        AppUpdatePolicy current = check(WEB, "1.3", "v1.3.27", link("1.3.27"));
        assert !current.hasUpdate && current.complete && current.status.contains("最新安卓版本");
        AppUpdatePolicy ahead = check("2026-12-13.10", "1.3", "1.3.27", link("1.3.27"));
        assert !ahead.hasUpdate && !ahead.complete && ahead.downloadUrl.isEmpty();
        assert ahead.status.contains("网页内容已更新");
        for (String url : new String[] {"", link("1.3.27"), link("1.3.28") + ".sha256",
                "https://example.org/lanmaospace.apk"}) {
            AppUpdatePolicy unavailable = check(WEB, "1.3", "1.3.28", url);
            assert !unavailable.hasUpdate && !unavailable.complete;
            assert unavailable.status.contains("无法核实") && unavailable.downloadUrl.isEmpty();
        }
        AppUpdatePolicy noNetwork = check("", "", "", "");
        assert !noNetwork.complete && !noNetwork.hasUpdate && !noNetwork.status.contains("已是");
        AppUpdatePolicy available = check("", "", "1.3.28", link("1.3.28"));
        assert available.complete && available.hasUpdate && !available.forceUpdate;
        assert available.versionKey.equals("apk:1.3.28");
        assert available.downloadUrl.equals(link("1.3.28"));
        AppUpdatePolicy required = check(WEB, "1.3.28", "1.3.29", link("1.3.29"));
        assert required.forceUpdate && required.hasUpdate;
        AppUpdatePolicy pending = check(WEB, "1.3.30", "1.3.29", link("1.3.29"));
        assert !pending.forceUpdate && !pending.hasUpdate && !pending.complete;
        AppUpdatePolicy staleConfig = new AppUpdatePolicy("1.3.27", WEB, WEB, "1.3", "1.3.28",
                link("1.3.28"), "older notes", "1.3.29", link("1.3.29"), "new notes");
        assert staleConfig.downloadUrl.equals(link("1.3.29")) && staleConfig.releaseNotes.equals("new notes");
        AppUpdatePolicy unavailableConfig = new AppUpdatePolicy("1.3.27", WEB, WEB, "1.3", "1.3.32",
                AppUpdatePolicy.SITE_APK, "", "1.3.27", link("1.3.27"), "");
        assert !unavailableConfig.hasUpdate && !unavailableConfig.complete;
        AppUpdatePolicy missingInstall = new AppUpdatePolicy("", WEB, WEB, "1.3", "", "", "",
                "1.3.29", link("1.3.29"), "notes");
        assert !missingInstall.hasUpdate && !missingInstall.complete;
        AppUpdatePolicy domesticEdge = check(WEB, "1.3", "1.3.30", AppUpdatePolicy.SITE_APK);
        assert domesticEdge.hasUpdate && domesticEdge.complete;
        assert domesticEdge.downloadUrl.equals(AppUpdatePolicy.SITE_APK);
        AppUpdatePolicy emptyEdgeVersion = check(WEB, "1.3", "", AppUpdatePolicy.SITE_APK);
        assert !emptyEdgeVersion.hasUpdate && !emptyEdgeVersion.complete;
        System.out.println("AppUpdatePolicy OK");
    }
}
