// Supabase 数据库结构版本与完整性只读核验：读取 memo-config.js 公开配置并调用 lanmao_schema_status()。
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const EXPECTED_SCHEMA_VERSION = '2026-12-12.1';
const TIMEOUTS = [15000, 30000, 60000];

export function parseMemoConfig(text) {
    const url = /url:\s*"(https:\/\/[^"]+)"/.exec(String(text || ''))?.[1]?.replace(/\/$/, '') || '';
    const anonKey = /anonKey:\s*"([^"]+)"/.exec(String(text || ''))?.[1] || '';
    if (!url || !anonKey) {
        throw new Error('无法从 memo-config.js 解析 Supabase url 或 anonKey');
    }
    return {url, anonKey};
}

export async function verifyDatabaseSchema({url, anonKey, fetchImpl = fetch, expectedVersion = EXPECTED_SCHEMA_VERSION} = {}) {
    let lastError = null;
    let response = null;
    for (const ms of TIMEOUTS) {
        try {
            response = await fetchImpl(`${url.replace(/\/$/, '')}/rest/v1/rpc/lanmao_schema_status`, {
                method: 'POST',
                headers: {
                    apikey: anonKey,
                    Authorization: `Bearer ${anonKey}`,
                    'Content-Type': 'application/json',
                    'Accept-Profile': 'public',
                    'Content-Profile': 'public',
                    'Cache-Control': 'no-store',
                },
                body: '{}',
                signal: AbortSignal.timeout(ms),
            });
            break;
        } catch (err) {
            lastError = err;
        }
    }

    if (!response) {
        return {
            status: 'unverified',
            ok: false,
            error: lastError,
            message: `数据库版本检查请求失败（${lastError?.name || 'Error'}）：${lastError?.message || '网络异常'}`,
        };
    }

    let payload = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }

    if (!response.ok) {
        const code = String(payload?.code || '');
        const msg = String(payload?.message || '');
        if (response.status === 404 || code === 'PGRST202' || /lanmao_schema_status/i.test(msg)) {
            return {
                status: 'missing_check_rpc',
                ok: false,
                httpStatus: response.status,
                payload,
                message: '正式数据库尚未部署版本自检函数（请运行 supabase/schema-version.sql）',
            };
        }
        return {
            status: 'error',
            ok: false,
            httpStatus: response.status,
            payload,
            message: `数据库版本自检接口异常（HTTP ${response.status}）：${msg || '未知错误'}`,
        };
    }

    const version = String(payload?.schema_version || '');
    const missing = Array.isArray(payload?.missing) ? payload.missing : [];
    const ok = Boolean(payload?.ok) && version === expectedVersion && missing.length === 0;
    if (!ok) {
        return {
            status: 'stale',
            ok: false,
            version,
            expectedVersion,
            missing,
            payload,
            message: version !== expectedVersion
                ? `数据库版本落后（线上 ${version || '未知'}，期望 ${expectedVersion}）`
                : `数据库存在缺失项：${missing.join(', ')}`,
        };
    }

    return {
        status: 'ok',
        ok: true,
        version,
        expectedVersion,
        missing: [],
        payload,
        message: `PASS: Supabase 数据库版本 (${version}) 与本地代码完全同步（${payload.tables_present}/${payload.tables_expected} 核心表、${payload.rpcs_present}/${payload.rpcs_expected} 接口、触发器与存储桶校验通过）`,
    };
}

async function main() {
    const configText = await readFile(new URL('../memo-config.js', import.meta.url), 'utf8');
    const {url, anonKey} = parseMemoConfig(configText);
    const result = await verifyDatabaseSchema({url, anonKey});
    console.log(result.message);
    if (result.missing?.length) {
        console.log('缺失/异常对象:', result.missing.join(', '));
    }
    if (result.payload?.modules) {
        console.log('模块状态:', JSON.stringify(result.payload.modules));
    }
    if (!result.ok) {
        process.exitCode = result.status === 'unverified' ? 1 : 2;
    }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    await main();
}
