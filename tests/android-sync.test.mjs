import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {syncAndroidWeb} from '../scripts/sync-android-web.mjs';
import {verifyAndroidWebSync} from '../scripts/verify-android-sync.mjs';

test('Android 打包资源同步与一致性校验通过，篡改或缺失文件立即拦截', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'lanmao-android-sync-'));
    try {
        const synced = syncAndroidWeb({outDir: tmpDir});
        assert.ok(synced.count > 50, '同步文件数应包含全站运行时资源');

        const okRes = verifyAndroidWebSync({outDir: tmpDir});
        assert.equal(okRes.ok, true, okRes.errors.join('; '));

        const manifest = JSON.parse(readFileSync(join(tmpDir, 'web-sync-manifest.json'), 'utf8'));
        const version = JSON.parse(readFileSync(new URL('../config/version.json', import.meta.url), 'utf8'));
        assert.equal(manifest.webVersion, version.webVersion);
        assert.equal(manifest.schemaVersion, version.schemaVersion);

        // 篡改 reader.js 必须检出哈希不一致
        const origReader = readFileSync(join(tmpDir, 'reader.js'), 'utf8');
        writeFileSync(join(tmpDir, 'reader.js'), origReader + '\n// stale');
        const modifiedRes = verifyAndroidWebSync({outDir: tmpDir});
        assert.equal(modifiedRes.ok, false);
        assert.ok(modifiedRes.errors.some(err => err.includes('reader.js')));
        writeFileSync(join(tmpDir, 'reader.js'), origReader);

        // 删除 config/version.json 必须检出缺失
        rmSync(join(tmpDir, 'config', 'version.json'));
        const missingRes = verifyAndroidWebSync({outDir: tmpDir});
        assert.equal(missingRes.ok, false);
        assert.ok(missingRes.errors.some(err => err.includes('config/version.json')));
    } finally {
        rmSync(tmpDir, {recursive: true, force: true});
    }
});
