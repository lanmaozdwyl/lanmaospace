import {availableParallelism} from 'node:os';

// 部署容器可能报告宿主机的全部核心数，限制同时启动的 Node 进程数。
export const jobs = Math.max(1, Math.min(4, availableParallelism() - 1));
export function testArgs() {
    return ['--test', '--test-reporter=spec', '--test-concurrency=' + jobs, ...TESTS];
}

// 单一测试清单：npm test 与 scripts/check.mjs 共用，避免两处清单漂移。
// permissions.test.mjs 需要 PGlite（npm run test:db 单独执行），不在默认清单内。
export const TESTS = [
    'tests/study.test.mjs',
    'tests/reader-storage.test.mjs',
    'tests/reader-book-db.test.mjs',
    'tests/reader-backup.test.mjs',
    'tests/reader-pdf.test.mjs',
    'tests/reader-worker.test.mjs',
    'tests/memo.test.mjs',
    'tests/guestbook-admin.test.mjs',
    'tests/avatar.test.mjs',
    'tests/tools.test.mjs',
    'tests/login-next.test.mjs',
    'tests/space.test.mjs',
    'tests/space-export.test.mjs',
    'tests/account-security.test.mjs',
    'tests/login-security.test.mjs',
    'tests/focus.test.mjs',
    'tests/mobile.test.mjs',
    'tests/android-export.test.mjs',
    'tests/android-native-bridge.test.mjs',
    'tests/android-sync.test.mjs',
    'tests/ambient.test.mjs',
    'tests/ambient-cloud.test.mjs',
    'tests/app-shell.test.mjs',
    'tests/signout.test.mjs',
    'tests/reader.test.mjs',
    'tests/reader-audio.test.mjs',
    'tests/ui-layout.test.mjs',
    'tests/ui-tokens.test.mjs',
    'tests/reader-highlight.test.mjs',
    'tests/reader-gesture.test.mjs',
    'tests/reader-records.test.mjs',
    'tests/reader-state-regressions.test.mjs',
    'tests/sbproxy.test.mjs',
    'tests/seo-policy.test.mjs',
    'tests/sdk-vendor.test.mjs',
    'tests/supabase-client.test.mjs',
    'tests/reference-integrity.test.mjs',
    'tests/release-gate.test.mjs',
    'tests/release-probe.test.mjs',
    'tests/guestbook-like.test.mjs',
    'tests/css-theme-guards.test.mjs',
    'tests/script-defer.test.mjs',
    'tests/reader-scroll-perf.test.mjs',
    'tests/schema-version.test.mjs',
    'tests/test-environment.test.mjs',
    'tests/architecture-regressions.test.mjs',
    'tests/site-config-consistency.test.mjs',
];
