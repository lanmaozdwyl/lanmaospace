import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readBuildManifest} from './sync-android-web.mjs';

const defaultRoot = fileURLToPath(new URL('../', import.meta.url));
const REQUIRED_WORKFLOW_TRIGGERS = [
    'android/**',
    '.github/workflows/build-apk.yml',
    'config/**',
    'scripts/build.mjs',
    'scripts/sync-android-web.mjs',
    'scripts/verify-android-sync.mjs',
    '*.html',
    '*.css',
    '*.js',
    '*.mjs',
    'lib/**',
    'study/**',
    'tools/**',
    'audio/**',
    'images/**',
];

function parseArgs(argv) {
    let outDir = join(defaultRoot, 'android', 'app', 'build', 'generated', 'webAssets', 'web');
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

function sha256File(filePath) {
    return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function collectFiles(dir, baseDir = dir, out = new Map()) {
    if (!existsSync(dir)) return out;
    for (const name of readdirSync(dir)) {
        if (dir === baseDir && name === 'web-sync-manifest.json') continue;
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
            collectFiles(full, baseDir, out);
        } else if (st.isFile()) {
            const rel = relative(baseDir, full).replaceAll('\\', '/');
            out.set(rel, full);
        }
    }
    return out;
}

function expectedAndroidFiles(repoRoot, excludeSuffixes) {
    const {files, dirs} = readBuildManifest(repoRoot);
    const expected = new Map();
    for (const file of files) {
        const normalized = file.replaceAll('\\', '/');
        expected.set(normalized, join(repoRoot, normalized));
    }
    for (const dir of dirs) {
        const dirPath = join(repoRoot, dir);
        if (!existsSync(dirPath)) continue;
        const walk = current => {
            for (const name of readdirSync(current)) {
                const full = join(current, name);
                const st = statSync(full);
                const normalized = relative(repoRoot, full).replaceAll('\\', '/');
                if (excludeSuffixes.some(suffix => normalized.endsWith(suffix))) continue;
                if (st.isDirectory()) walk(full);
                else if (st.isFile()) expected.set(normalized, full);
            }
        };
        walk(dirPath);
    }
    return expected;
}

function verifyWorkflowConfig(repoRoot, errors) {
    const workflowPath = join(repoRoot, '.github', 'workflows', 'build-apk.yml');
    if (!existsSync(workflowPath)) {
        errors.push('缺失 .github/workflows/build-apk.yml');
        return;
    }
    const yml = readFileSync(workflowPath, 'utf8');
    for (const pattern of REQUIRED_WORKFLOW_TRIGGERS) {
        if (!yml.includes(`'${pattern}'`) && !yml.includes(`"${pattern}"`)) {
            errors.push(`build-apk.yml 缺少自动触发路径: ${pattern}`);
        }
    }
    if (!yml.includes('node scripts/verify-android-sync.mjs')) {
        errors.push('build-apk.yml 缺少 node scripts/verify-android-sync.mjs 校验步骤');
    }
}

export function verifyAndroidWebSync({root: repoRoot = defaultRoot, outDir} = {}) {
    const target = outDir || join(repoRoot, 'android', 'app', 'build', 'generated', 'webAssets', 'web');
    const errors = [];
    const {excludeSuffixes} = readBuildManifest(repoRoot);
    const expected = expectedAndroidFiles(repoRoot, excludeSuffixes);
    const actual = collectFiles(target);

    if (!existsSync(target)) {
        errors.push(`Android 同步目录不存在: ${target}`);
    }

    for (const [rel, srcPath] of expected) {
        const syncedPath = actual.get(rel);
        if (!syncedPath) {
            errors.push(`缺失文件: ${rel}`);
            continue;
        }
        if (sha256File(srcPath) !== sha256File(syncedPath)) {
            errors.push(`文件内容不一致: ${rel}`);
        }
    }

    for (const rel of actual.keys()) {
        if (!expected.has(rel)) {
            errors.push(`存在多余旧文件: ${rel}`);
        }
    }

    const versionSrcPath = join(repoRoot, 'config', 'version.json');
    const versionOutPath = join(target, 'config', 'version.json');
    if (existsSync(versionSrcPath) && existsSync(versionOutPath)) {
        if (sha256File(versionSrcPath) !== sha256File(versionOutPath)) {
            errors.push('config/version.json 版本信息与源码不一致');
        }
    }

    verifyWorkflowConfig(repoRoot, errors);
    return {
        ok: errors.length === 0,
        checkedCount: expected.size,
        errors,
    };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const {outDir} = parseArgs(process.argv.slice(2));
    const result = verifyAndroidWebSync({outDir});
    if (!result.ok) {
        console.error('FAIL: Android web assets are out of sync:');
        for (const err of result.errors) console.error(`  - ${err}`);
        process.exitCode = 1;
    } else {
        console.log(`PASS: Android web assets verified (${result.checkedCount} files match latest web runtime)`);
    }
}
