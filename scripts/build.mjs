import './check.mjs';
import {mkdirSync, copyFileSync, cpSync, existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'dist');
// Cloudflare 使用干净 checkout；本地存在 dist 时拒绝覆盖，避免旧文件混入。
if (existsSync(out)) throw Error('dist 已存在，请先将旧目录移走，再重新构建。');

const manifest = JSON.parse(readFileSync(join(root, 'config', 'assets.json'), 'utf8'));
const files = Array.isArray(manifest.files) ? manifest.files : [];
const dirs = Array.isArray(manifest.dirs) ? manifest.dirs : [];
const excludeSuffixes = Array.isArray(manifest.excludeSuffixes) ? manifest.excludeSuffixes : [];

mkdirSync(out);
for (const file of files) {
    const dest = join(out, file);
    mkdirSync(dirname(dest), {recursive: true});
    copyFileSync(join(root, file), dest);
}
// 保留 pdf.worker.mjs 过滤作为防回归兜底，避免 lib/ 下误引入与根目录重复的 2.2 MB worker 副本。
for (const dir of dirs) {
    cpSync(join(root, dir), join(out, dir), {
        recursive: true,
        filter: src => {
            const normalized = src.replaceAll('\\', '/');
            return !excludeSuffixes.some(suffix => normalized.endsWith(suffix));
        },
    });
}
console.log('PASS: dist contains only website runtime files');
