import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {EXPECTED_SCHEMA_VERSION, parseMemoConfig, verifyDatabaseSchema} from '../scripts/verify-db.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sqlDir = join(root, 'supabase');

test('supabase/*.sql 中定义的所有表、函数与触发器均已纳入 schema-version.sql 自检清单', () => {
    const schemaVersionSql = readFileSync(join(sqlDir, 'schema-version.sql'), 'utf8');
    const tables = new Set();
    const funcs = new Set();
    const triggers = new Set();

    for (const file of readdirSync(sqlDir).filter(f => f.endsWith('.sql'))) {
        const text = readFileSync(join(sqlDir, file), 'utf8');
        for (const m of text.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z0-9_]+)/gi)) {
            tables.add(m[1]);
        }
        for (const m of text.matchAll(/create\s+(?:or\s+replace\s+)?function\s+public\.([a-z0-9_]+)\s*\(/gi)) {
            funcs.add(m[1]);
        }
        for (const m of text.matchAll(/create\s+trigger\s+([a-z0-9_]+)/gi)) {
            triggers.add(m[1]);
        }
    }

    assert.equal(tables.size, 13, `核心表应为 13 张，实际扫出 ${tables.size} 张: ${[...tables].join(', ')}`);
    for (const table of tables) {
        assert.ok(schemaVersionSql.includes(`'${table}'`), `schema-version.sql 漏掉了表 ${table}`);
    }
    for (const fn of funcs) {
        assert.ok(schemaVersionSql.includes(`public.${fn}(`), `schema-version.sql 漏掉了函数 public.${fn}`);
    }
    for (const trg of triggers) {
        assert.ok(schemaVersionSql.includes(`'${trg}:`), `schema-version.sql 漏掉了触发器 ${trg}`);
    }
    assert.ok(schemaVersionSql.includes(`'${EXPECTED_SCHEMA_VERSION}'`), 'schema-version.sql 与 verify-db.mjs 版本号必须一致');
    const adminJs = readFileSync(join(root, 'guestbook-admin.js'), 'utf8');
    assert.ok(adminJs.includes(`'${EXPECTED_SCHEMA_VERSION}'`), 'guestbook-admin.js 与 verify-db.mjs 版本号必须一致');
});

test('verifyDatabaseSchema 准确识别版本一致、版本落后、缺项、未部署与网络失败', async () => {
    const configText = readFileSync(join(root, 'memo-config.js'), 'utf8');
    const {url, anonKey} = parseMemoConfig(configText);
    assert.ok(url.startsWith('https://') && anonKey.length >= 20);

    let capturedHeaders = null;
    const okRes = await verifyDatabaseSchema({
        url,
        anonKey,
        fetchImpl: async (_u, opts) => {
            capturedHeaders = opts?.headers;
            return new Response(JSON.stringify({
                schema_version: EXPECTED_SCHEMA_VERSION,
                ok: true,
                tables_expected: 13,
                tables_present: 13,
                rpcs_expected: 17,
                rpcs_present: 17,
                modules: {memo: true, space: true, guestbook: true, ambient: true, storage: true},
                missing: [],
            }), {status: 200});
        },
    });
    assert.equal(okRes.status, 'ok');
    assert.equal(okRes.ok, true);
    assert.equal(capturedHeaders?.['Accept-Profile'], 'public');
    assert.equal(capturedHeaders?.['Content-Profile'], 'public');

    const badModulesRes = await verifyDatabaseSchema({
        url,
        anonKey,
        fetchImpl: async () => new Response(JSON.stringify({
            schema_version: EXPECTED_SCHEMA_VERSION,
            ok: true,
            tables_expected: 13,
            tables_present: 12,
            rpcs_expected: 17,
            rpcs_present: 17,
            modules: {memo: true, space: true, guestbook: false, ambient: true, storage: true},
            missing: [],
        }), {status: 200}),
    });
    assert.equal(badModulesRes.status, 'stale');
    assert.equal(badModulesRes.ok, false);
    assert.match(badModulesRes.message, /guestbook/);

    const staleRes = await verifyDatabaseSchema({
        url,
        anonKey,
        fetchImpl: async () => new Response(JSON.stringify({
            schema_version: EXPECTED_SCHEMA_VERSION,
            ok: false,
            missing: ['table:public.ambient_track_deletions', 'rpc:public.guestbook_like_state()'],
        }), {status: 200}),
    });
    assert.equal(staleRes.status, 'stale');
    assert.equal(staleRes.ok, false);
    assert.match(staleRes.message, /ambient_track_deletions/);

    const oldVersionRes = await verifyDatabaseSchema({
        url,
        anonKey,
        fetchImpl: async () => new Response(JSON.stringify({
            schema_version: '2026-11-01.0',
            ok: true,
            missing: [],
        }), {status: 200}),
    });
    assert.equal(oldVersionRes.status, 'stale');
    assert.match(oldVersionRes.message, /版本落后/);

    const missingRpcRes = await verifyDatabaseSchema({
        url,
        anonKey,
        fetchImpl: async () => new Response(JSON.stringify({
            code: 'PGRST202',
            message: 'Could not find the function public.lanmao_schema_status without parameters',
        }), {status: 404}),
    });
    assert.equal(missingRpcRes.status, 'missing_check_rpc');
    assert.equal(missingRpcRes.ok, false);

    const offlineRes = await verifyDatabaseSchema({
        url,
        anonKey,
        fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
    });
    assert.equal(offlineRes.status, 'unverified');
    assert.equal(offlineRes.ok, false);
});

test('数据库自检在网关错误后重新读取，普通 404 或 403 不会误报为缺少 SQL 函数', async () => {
    let count = 0;
    const cfg = parseMemoConfig(readFileSync(join(root, 'memo-config.js'), 'utf8'));
    const recovered = await verifyDatabaseSchema({...cfg, fetchImpl: async () => {
        if (++count === 1) return new Response('proxy temporarily unavailable', {status: 502});
        return Response.json({
            schema_version: EXPECTED_SCHEMA_VERSION, ok: true, tables_expected: 13, tables_present: 13,
            rpcs_expected: 17, rpcs_present: 17, modules: {memo: true, space: true, guestbook: true, ambient: true, storage: true},
            missing: [],
        });
    }});
    assert.equal(count, 2);
    assert.equal(recovered.status, 'ok');
    for (const status of [403, 404]) {
        const unknown = await verifyDatabaseSchema({...cfg, fetchImpl: async () => new Response(
            JSON.stringify({message: '提示文字不应抄入构建日志'}), {status})});
        assert.equal(unknown.status, 'error');
        assert.doesNotMatch(unknown.message, /提示文字|运行 supabase/);
    }
    const unavailable = await verifyDatabaseSchema({...cfg, fetchImpl: async () =>
        new Response('busy', {status: 429, headers: {'retry-after': '60'}})});
    assert.equal(unavailable.status, 'unverified');
});
