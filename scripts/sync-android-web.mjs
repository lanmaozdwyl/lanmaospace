import {createHash} from 'node:crypto';
import {copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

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

export function readBuildManifest(repoRoot = root) {
    const raw = JSON.parse(readFileSync(join(repoRoot, 'config', 'assets.json'), 'utf8'));
    const serverOnly = new Set(Array.isArray(raw.serverOnly) ? raw.serverOnly : []);
    const excludeSuffixes = Array.isArray(raw.excludeSuffixes) ? raw.excludeSuffixes : [];
    const files = (Array.isArray(raw.files) ? raw.files : []).filter(f => !serverOnly.has(f));
    const dirs = Array.isArray(raw.dirs) ? raw.dirs : [];
    return {files, dirs, serverOnly, excludeSuffixes};
}

function collectSyncedFiles(dir, baseDir = dir, out = {}) {
    let count = 0;
    let bytes = 0;
    for (const name of readdirSync(dir)) {
        if (dir === baseDir && name === 'web-sync-manifest.json') continue;
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
            const sub = collectSyncedFiles(full, baseDir, out);
            count += sub.count;
            bytes += sub.bytes;
        } else if (st.isFile()) {
            const rel = relative(baseDir, full).replaceAll('\\', '/');
            out[rel] = createHash('sha256').update(readFileSync(full)).digest('hex');
            count++;
            bytes += st.size;
        }
    }
    return {count, bytes, files: out};
}

export function syncAndroidWeb({outDir, root: repoRoot = root} = {}) {
    const target = outDir || join(repoRoot, 'android', 'app', 'build', 'generated', 'webAssets', 'web');
    const {files, dirs, excludeSuffixes} = readBuildManifest(repoRoot);
    const versionMeta = JSON.parse(readFileSync(join(repoRoot, 'config', 'version.json'), 'utf8'));

    rmSync(target, {recursive: true, force: true});
    mkdirSync(target, {recursive: true});

    for (const file of files) {
        const dest = join(target, file);
        mkdirSync(dirname(dest), {recursive: true});
        copyFileSync(join(repoRoot, file), dest);
    }
    for (const dir of dirs) {
        cpSync(join(repoRoot, dir), join(target, dir), {
            recursive: true,
            filter: src => {
                const normalized = src.replaceAll('\\', '/');
                return !excludeSuffixes.some(suffix => normalized.endsWith(suffix));
            },
        });
    }

    const stats = collectSyncedFiles(target);
    writeFileSync(join(target, 'web-sync-manifest.json'), JSON.stringify({
        webVersion: versionMeta.webVersion,
        schemaVersion: versionMeta.schemaVersion,
        androidMinVersion: versionMeta.androidMinVersion,
        fileCount: stats.count,
        files: stats.files,
    }, null, 2));

    return {outDir: target, count: stats.count, bytes: stats.bytes};
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const {outDir} = parseArgs(process.argv.slice(2));
    const {count, bytes} = syncAndroidWeb({outDir});
    const mb = (bytes / (1024 * 1024)).toFixed(2);
    console.log(`Synced ${count} web runtime files (${mb} MB) -> ${outDir}`);
}
