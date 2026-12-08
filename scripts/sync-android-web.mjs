import {copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const SERVER_ONLY = new Set(['_worker.js', '_headers', '_redirects', '_routes.json', 'robots.txt', 'sitemap.xml']);

function parseArgs(argv) {
    let outDir = join(root, 'android', 'app', 'build', 'generated', 'webAssets', 'web');
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--out') {
            const val = argv[i + 1];
            if (!val) throw new Error('--out requires a directory path');
            outDir = resolve(process.cwd(), val);
            i++;
        }
    }
    return {outDir};
}

function readBuildManifest() {
    const buildSrc = readFileSync(join(root, 'scripts', 'build.mjs'), 'utf8');
    const filesMatch = buildSrc.match(/const files=\[([^\]]+)\]/);
    const dirsMatch = buildSrc.match(/for\(const dir of \[([^\]]+)\]/);
    if (!filesMatch || !dirsMatch) {
        throw new Error('Could not parse files/dirs list from scripts/build.mjs');
    }
    const extractStrings = raw => [...raw.matchAll(/'([^']+)'/g)].map(m => m[1]);
    const files = extractStrings(filesMatch[1]).filter(f => !SERVER_ONLY.has(f));
    const dirs = extractStrings(dirsMatch[1]);
    return {files, dirs};
}

function measureDir(dir) {
    let count = 0;
    let bytes = 0;
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
            const sub = measureDir(full);
            count += sub.count;
            bytes += sub.bytes;
        } else if (st.isFile()) {
            count++;
            bytes += st.size;
        }
    }
    return {count, bytes};
}

export function syncAndroidWeb({outDir} = {}) {
    const target = outDir || join(root, 'android', 'app', 'build', 'generated', 'webAssets', 'web');
    const {files, dirs} = readBuildManifest();

    rmSync(target, {recursive: true, force: true});
    mkdirSync(target, {recursive: true});

    for (const file of files) {
        copyFileSync(join(root, file), join(target, file));
    }
    for (const dir of dirs) {
        cpSync(join(root, dir), join(target, dir), {
            recursive: true,
            filter: src => !src.replaceAll('\\', '/').endsWith('/pdf.worker.mjs'),
        });
    }

    const stats = measureDir(target);
    return {outDir: target, ...stats};
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const {outDir} = parseArgs(process.argv.slice(2));
    const {count, bytes} = syncAndroidWeb({outDir});
    const mb = (bytes / (1024 * 1024)).toFixed(2);
    console.log(`Synced ${count} web runtime files (${mb} MB) -> ${outDir}`);
}
