// 只读正式站验收。外站只请求公开的静态文件，不请求账户、配置或笔记内容。
import {readFile} from 'node:fs/promises';
import {readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseMemoConfig, verifyDatabaseSchema} from './verify-db.mjs';
import {readBuildManifest} from './sync-android-web.mjs';
import {mapLimited, readProbe} from './release-probe.mjs';

const defaultSite = 'https://lanmaospace-app.pages.dev';
const root = new URL('../', import.meta.url);
const localText = path => readFile(new URL(path, root), 'utf8');
const digest = value => createHash('sha256').update(value).digest('hex');
const textHash = text => digest(text.replaceAll('\r\n', '\n'));
const markers = new Map([
    ['memo.html', ['backup-panel', 'conflict-panel', 'preview-dialog', 'memo-sync-status', 'clear-search-button']],
    ['reader.html', ['reader-audio-panel','reader-audio-select','reader-audio.js']],
    ['index.html', ['id="hello"', 'blue-hour.svg', 'id="writing"', 'id="projects"', 'desk.html']],
    ['desk.html', ['spotlight-close', 'guestbookStatus', 'home-simple', 'home-account', 'home-primary-action', 'ambient-credits', 'data-sound="forest"', 'ambient.js']],
    ['login.html', ['login-form', 'login-panel', 'recovery-form']],
    ['account.html', ['account-reset-password','account-signout-all','account-actions']],
    ['space.html', ['space-form','member-list','post-list','edit-post-form','member-search-form','reports-panel','export-space','space-usage','toggle-member-block','blocks-panel']],
    ['profile.html', ['avatar-presets', 'avatar-upload', 'avatar-preview', 'data-header-avatar']],
    ['tools/index.html', ['tools-search', 'data-filter="translate"', 'deepl.com/translator']],
    ['study/index.html', ['study-main', 'study-form', 'review-session', 'card-manager', 'focus-main-timer', 'ambient-master-play', 'study/study.js']],
    ['404.html', ['页面未找到']],
    ['offline.html', ['暂时无法连接']],
]);

// 和 Web / 安卓共用打包清单。新增模块自动加入，排除服务端规则和站点配置。
export async function releaseAssets() {
    const {files, dirs, excludeSuffixes, serverOnly} = readBuildManifest();
    const paths = new Set(files);
    for (const dir of dirs) {
        for (const name of readdirSync(new URL(dir + '/', root), {recursive: true})) {
            const path = dir + '/' + name.replaceAll('\\', '/');
            if (!excludeSuffixes.some(suffix => path.endsWith(suffix))) paths.add(path);
        }
    }
    const assets = [];
    for (const path of [...paths].sort()) {
        if (serverOnly.has(path) || path === 'memo-config.js') continue;
        if (path.endsWith('.html')) {
            const html = await localText(path);
            const refs = [...html.matchAll(/\b(?:src|href)=["']([^"']+\.(?:css|m?js)\?v=[\w.-]+)["']/g)]
                .map(m => m[1]).filter(ref => !ref.includes('://'));
            const required = markers.get(path) || [/<title>([^<]+)<\/title>/i.exec(html)?.[1] || '<html'];
            assets.push({path, markers: [...new Set([...required, ...refs])]});
        } else if (/\.(?:m?js|css)$/.test(path) || ['config/version.json', 'audio/manifest.json', 'manifest.json'].includes(path)) {
            assets.push({path, hash: textHash(await localText(path))});
        }
    }
    for (const track of JSON.parse(await localText('audio/manifest.json'))) {
        if (!paths.has(track.file)) throw new Error('声音文件不在运行清单内 ' + track.file);
        assets.push({path: track.file, audio: track});
    }
    return assets;
}

function mismatch(asset, headers, data) {
    const {path, audio, markers} = asset;
    const type = (headers.get('content-type') || '').toLowerCase();
    if (audio) {
        if (!type.startsWith('audio/')) return '音频类型错误';
        return data.length === audio.bytes && digest(data) === audio.sha256 ? '' : '音频长度或摘要不匹配';
    }
    if (markers) {
        if (!type.includes('text/html')) return '页面类型错误';
        if (!/\b(no-cache|no-store)\b/i.test(headers.get('cache-control') || '')) return '页面缓存策略异常';
        if (path === 'login.html') {
            const csp = headers.get('content-security-policy') || '';
            if (/(?:^|;)\s*script-src\s+([^;]+)/i.exec(csp)?.[1]?.trim() !== "'self'") return 'CSP script-src 异常';
        }
        const missing = markers.filter(marker => !data.includes(marker));
        return missing.length ? '缺少标记 ' + missing.join(', ') : '';
    }
    if (/\.m?js$/.test(path) && !type.includes('javascript')) return '脚本类型错误';
    if (path.endsWith('.css') && !type.includes('text/css')) return '样式类型错误';
    return textHash(data) === asset.hash ? '' : '文件摘要不匹配';
}

export async function probeAsset(asset, {site = defaultSite, fetchImpl = fetch, ...options} = {}) {
    const {path} = asset;
    const url = path.replace(/\/index\.html$/, '/');
    try {
        const {response, value, attempts} = await readProbe(
            signal => fetchImpl(`${site}/${url}?verify=${Date.now()}`, {signal, headers: {'Cache-Control': 'no-cache'}}),
            async res => {
                if (!res.ok) {
                    res.body?.cancel().catch(() => {});
                    return null;
                }
                return asset.audio ? Buffer.from(await res.arrayBuffer()) : res.text();
            }, options);
        const detail = `HTTP ${response.status}` + (attempts > 1 ? ` 第 ${attempts} 次` : '');
        if (!response.ok) {
            const state = [404, 410].includes(response.status) ? 'stale' : 'unverified';
            return {path, state, detail};
        }
        const error = mismatch(asset, response.headers, value);
        return {path, state: error ? 'stale' : 'match', detail: error ? detail + ' ' + error : detail};
    } catch (error) {
        const detail = /^HTTP \d{3}$/.test(error.message) ? error.message : error.name;
        return {path, state: 'unverified', detail};
    }
}

async function main() {
    const site = (process.argv[2] || defaultSite).replace(/\/$/, '');
    const assets = await releaseAssets();
    const stale = [], unverified = [];
    const labels = {match: 'MATCH', stale: 'OLD_OR_DIFFERENT', unverified: 'REQUEST_FAILED'};
    const record = ({path, state, detail}) => {
        console.log(`${path}: ${labels[state]} ${detail}`);
        if (state === 'stale') stale.push(path);
        if (state === 'unverified') unverified.push(path);
    };

    // 等待新部署时先读版本文件，避免整包反复下载。版本一致仍须逐个检查。
    const signal = AbortSignal.timeout(135000);
    const versionPath = 'config/version.json';
    const version = assets.find(asset => asset.path === versionPath);
    if (!version) throw new Error('缺少发布版本文件 ' + versionPath);
    const checked = await probeAsset(version, {site, signal});
    record(checked);
    if (checked.state === 'match') {
        const others = assets.filter(asset => asset !== version);
        const results = await mapLimited(others, 4, asset => probeAsset(asset, {site, signal}));
        results.forEach(record);
    } else {
        console.log('尚未确认预期版本，跳过本轮其余静态文件。');
    }

    try {
        const db = await verifyDatabaseSchema(parseMemoConfig(await localText('memo-config.js')));
        console.log(db.message);
        if (!db.ok) {
            const definite = ['stale', 'missing_check_rpc'].includes(db.status);
            (definite ? stale : unverified).push('supabase:schema-version');
        }
    } catch {
        unverified.push('supabase:schema-version');
        console.log('数据库结构版本暂时无法核验。');
    }

    if (stale.length) console.log(`NOT_READY: ${stale.length} 项与预期不一致或缺失 — ${stale.join(', ')}`);
    if (unverified.length) console.log(`INCONCLUSIVE: ${unverified.length} 项暂时无法核验 — ${unverified.join(', ')}`);
    if (stale.length || unverified.length) {
        process.exitCode = 2;
    } else {
        console.log(`PASS: 正式站 ${assets.length} 项页面及资源与本地发布清单匹配，数据库版本检查通过。`);
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
