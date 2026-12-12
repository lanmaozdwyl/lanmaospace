import {readdirSync} from 'node:fs';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join, relative} from 'node:path';
import {mapLimited} from './release-probe.mjs';
import {TESTS, testArgs, jobs} from './test-list.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const skippedDirs = new Set(['.git', 'node_modules', 'dist', 'build', '.gradle']);

function collect(dir) {
    const files = [];
    for (const item of readdirSync(dir, {withFileTypes: true})) {
        if (skippedDirs.has(item.name)) continue;
        const file = join(dir, item.name);
        if (item.isDirectory()) files.push(...collect(file));
        else if (/\.m?js$/.test(item.name)) files.push(file);
    }
    return files;
}

function syntax(file) {
    return new Promise((resolve, reject) => {
        const name = relative(root, file);
        const child = spawn(process.execPath, ['--check', file], {
            cwd: root, windowsHide: true,
            // 即便配置文件有语法错误，构建日志也只显示文件名。
            stdio: name === 'memo-config.js' ? 'ignore' : 'inherit',
        });
        child.once('error', reject);
        child.once('close', (code, signal) => resolve(code === 0 ? null : name + ' (' + (signal || code) + ')'));
    });
}

const files = collect(root);
console.log(`[check] Node ${process.version} ${process.platform}/${process.arch}, ${jobs} workers, ${files.length} JS files`);
const started = Date.now();
const failed = (await mapLimited(files, jobs, syntax)).filter(Boolean);
if (failed.length) throw new Error('语法检查失败 ' + failed.join(', '));
console.log(`[check] syntax OK in ${Date.now() - started} ms, testing ${TESTS.length} files`);
const result = spawnSync(process.execPath, testArgs(), {cwd: root, stdio: 'inherit'});
if (result.error) throw result.error;
if (result.status !== 0) {
    console.error('[check] tests failed', result.signal || result.status);
    process.exit(result.status || 1);
}
console.log('PASS: JavaScript syntax and regression tests');
