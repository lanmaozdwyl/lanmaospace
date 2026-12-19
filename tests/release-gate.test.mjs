import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {auditReleaseSite} from '../scripts/verify-space-release-gate.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

function makeMinimalSite({versioned = true, omitLibUiOnOffline = false, omitSwToken = false, navVersionMismatch = false, omitVersionJson = false} = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'lanmao-release-gate-'));
    mkdirSync(join(dir, 'config'), {recursive: true});
    mkdirSync(join(dir, 'lib/ui'), {recursive: true});
    mkdirSync(join(dir, 'lib/core'), {recursive: true});

    const suffix = versioned ? '?v=20261215a' : '';
    writeFileSync(join(dir, 'config/assets.json'), JSON.stringify({
        files: ['index.html', 'reader.html', 'reader.js', 'offline.html', 'sw.js', 'config/version.json', 'style.css'],
        dirs: ['lib'],
        excludeSuffixes: [],
    }));
    if (!omitVersionJson) {
        writeFileSync(join(dir, 'config/version.json'), JSON.stringify({
            webVersion: '2026-12-15.1',
            schemaVersion: '2026-12-13.1',
            androidMinVersion: '1.3',
        }));
    }
    writeFileSync(join(dir, 'style.css'), 'body{}');
    writeFileSync(join(dir, 'reader.js'), 'export {};');
    writeFileSync(join(dir, 'lib/ui/tokens.css'), ':root{}');
    writeFileSync(join(dir, 'lib/ui/fallback-start.css'), 'body{}');
    writeFileSync(join(dir, 'index.html'), `<link rel="stylesheet" href="/lib/ui/tokens.css${suffix}">`);
    writeFileSync(join(dir, 'reader.html'), `<link rel="stylesheet" href="/lib/ui/tokens.css${suffix}"><script src="/reader.js?v=20261214a"></script>`);
    writeFileSync(join(dir, 'offline.html'), omitLibUiOnOffline
        ? '<link rel="stylesheet" href="/style.css">'
        : `<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/lib/ui/tokens.css${suffix}">`);

    const swAssets = omitSwToken
        ? ['/offline.html', '/style.css']
        : ['/offline.html', '/style.css', `/lib/ui/tokens.css${suffix}`];
    writeFileSync(join(dir, 'sw.js'), `const CACHE_NAME='lanmaospace-shell-test';\nconst ASSETS=${JSON.stringify(swAssets)};\n`);
    writeFileSync(join(dir, 'lib/core/navigation-assets.mjs'), `export const NAVIGATION_ASSETS = Object.freeze({\n  reader: ['${navVersionMismatch ? '/reader.js?v=old' : '/reader.js?v=20261214a'}'],\n});\n`);
    return dir;
}

test('真实仓库站点结构通过基础清单元检验且预取地址与 HTML 一致', () => {
    const audit = auditReleaseSite(repoRoot);
    assert.equal(audit.manifestSource, 'site');
    const articles = JSON.parse(readFileSync(join(repoRoot, 'content/published.json'), 'utf8'));
    assert.equal(audit.htmlPagesCount, 12 + articles.length);
    assert.deepEqual(audit.navigationMismatches, []);
    assert.deepEqual(audit.offlineStylesheetGaps, []);
    assert.ok(audit.webVersion.length > 0);
});

test('发布审计精确识别未带 ?v=、未接入 lib/ui、SW 缺离线样式与预取漂移四类缺陷', () => {
    const clean = makeMinimalSite();
    try {
        const res = auditReleaseSite(clean);
        assert.equal(res.unversionedCount, 0);
        assert.deepEqual(res.pagesWithoutLibUi, []);
        assert.deepEqual(res.offlineStylesheetGaps, []);
        assert.deepEqual(res.navigationMismatches, []);
    } finally {
        rmSync(clean, {recursive: true, force: true});
    }

    const unversioned = makeMinimalSite({versioned: false});
    try {
        assert.equal(auditReleaseSite(unversioned).unversionedCount, 3);
    } finally {
        rmSync(unversioned, {recursive: true, force: true});
    }

    const missingUi = makeMinimalSite({omitLibUiOnOffline: true});
    try {
        assert.deepEqual(auditReleaseSite(missingUi).pagesWithoutLibUi, ['offline.html']);
    } finally {
        rmSync(missingUi, {recursive: true, force: true});
    }

    const swGap = makeMinimalSite({omitSwToken: true});
    try {
        assert.deepEqual(auditReleaseSite(swGap).offlineStylesheetGaps, ['/lib/ui/tokens.css?v=20261215a']);
    } finally {
        rmSync(swGap, {recursive: true, force: true});
    }

    const navMismatch = makeMinimalSite({navVersionMismatch: true});
    try {
        assert.equal(auditReleaseSite(navMismatch).navigationMismatches.length, 1);
    } finally {
        rmSync(navMismatch, {recursive: true, force: true});
    }

    const noVer = makeMinimalSite({omitVersionJson: true});
    try {
        assert.throws(() => auditReleaseSite(noVer), /缺少 config\/version\.json/);
    } finally {
        rmSync(noVer, {recursive: true, force: true});
    }
});
