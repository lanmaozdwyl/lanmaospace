// 仅供回归测试使用。只有本地自动探测确认缺少可选工具才允许跳过。
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {accessSync, constants, mkdtempSync, rmSync, statSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {delimiter, join, resolve} from 'node:path';

const root = new URL('../', import.meta.url);
const isTruthy = value => Boolean(value && !/^(false|0)$/i.test(String(value).trim()));
// Cloudflare Pages 静态构建容器会自动注入 CI=true 和 CF_PAGES=1，但不提供 JDK 17 或无头浏览器；
// 完整门禁由 GitHub Actions Website checks 强制执行，普通 CI 与 GitHub Actions 下仍不得静默跳过。
const isCloudflarePages = env => isTruthy(env.CF_PAGES) && !isTruthy(env.GITHUB_ACTIONS);
const inCI = env => !isCloudflarePages(env) && [env.CI, env.GITHUB_ACTIONS].some(isTruthy);

function requireSuccess(result, step) {
    if (result.error) throw new Error(step + ' 失败：' + result.error.message, {cause: result.error});
    assert.equal(result.status, 0, [step + ' 失败', result.signal, result.stderr, result.stdout].filter(Boolean).join('\n'));
}

export function runAppUpdatePolicy({env = process.env, platform = process.platform, spawn = spawnSync} = {}) {
    const home = env.JAVA_HOME;
    if (home !== undefined && !home.trim()) throw new Error('JAVA_HOME 为空，请指向 JDK 17+ 根目录');
    const run = (name, args) => spawn(home ? join(home, 'bin', name) : name, args, {
        cwd: root, env, windowsHide: true, timeout: 30000, encoding: 'utf8',
    });
    const unavailable = reason => {
        const message = reason + '，安卓更新测试需要 JDK 17+';
        if (home || inCI(env)) throw new Error((home ? 'JAVA_HOME 配置不可用' : 'CI 环境缺少工具') + '：' + message);
        return {skip: message};
    };
    for (const name of ['javac', 'java']) {
        const probe = run(name, ['-version']);
        const output = [probe.stdout, probe.stderr].join('\n');
        if (probe.error?.code === 'ENOENT') return unavailable('找不到 ' + name);
        // macOS 的系统启动器即使未安装 Java 也在 PATH 中。其他非零结果须保留原始错误。
        if (platform === 'darwin' && !probe.error && probe.status === 1 && /Unable to locate a Java Runtime/i.test(output)) {
            return unavailable(name + ' 是 macOS 占位程序，未找到 Java 运行环境');
        }
        requireSuccess(probe, (home ? 'JAVA_HOME 下的 ' : '') + name + ' -version');
        const version = name === 'javac' ? /^javac\s+(\d+(?:\.\d+)*)/m : /^(?:openjdk|java) version "(\d+(?:\.\d+)*)/m;
        const number = output.match(version)?.[1];
        if (!number) throw new Error('无法识别 ' + name + ' 版本：' + output);
        if (Number(number.split('.')[0]) < 17) return unavailable(name + ' ' + number + ' 版本不足');
    }

    const dest = mkdtempSync(join(tmpdir(), 'lanmao-update-policy-'));
    try {
        const compile = run('javac', ['--release', '17', '-encoding', 'UTF-8', '-d', dest,
            'android/app/src/main/java/space/lanmao/app/AppUpdatePolicy.java', 'tests/java/AppUpdatePolicyTest.java']);
        requireSuccess(compile, 'javac 编译 AppUpdatePolicyTest');
        const result = run('java', ['-ea', '-cp', dest, 'space.lanmao.app.AppUpdatePolicyTest']);
        requireSuccess(result, 'java 执行 AppUpdatePolicyTest');
        return result;
    } finally {
        rmSync(dest, {recursive: true, force: true});
    }
}

function executable(file) {
    try {
        if (!statSync(file).isFile()) return false;
        accessSync(file, constants.X_OK);
        return true;
    } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) return false;
        throw error;
    }
}

// 两个入口各自保留原来的首选变量。Playwright 需要绝对路径，命令名也先解析到文件。
export function findChrome({env = process.env, platform = process.platform, home = homedir(),
    available = executable, playwright = false} = {}) {
    const dirs = (env.PATH || '').split(delimiter).filter(Boolean);
    function onPath(name) {
        const file = platform === 'win32' && !/\.exe$/i.test(name) ? name + '.exe' : name;
        return dirs.map(dir => resolve(dir, file)).find(available);
    }
    const keys = playwright ? ['CHROME_BIN', 'LANMAO_CHROME_BIN'] : ['LANMAO_CHROME_BIN', 'CHROME_BIN'];
    for (const key of keys) {
        const value = env[key];
        if (value === undefined) continue;
        const explicitPath = /[\\/]/.test(value);
        const path = explicitPath ? resolve(value) : value.trim() && onPath(value);
        if (!path || (explicitPath && !available(path))) throw new Error(key + ' 未指向可执行的 Chrome/Chromium');
        return path;
    }

    if (platform === 'darwin') {
        for (const dir of ['/Applications', join(home, 'Applications')]) {
            for (const app of ['Google Chrome', 'Chromium']) {
                const path = join(dir, app + '.app', 'Contents', 'MacOS', app);
                if (available(path)) return path;
            }
        }
    }
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome']) {
        const path = onPath(name);
        if (path) return path;
    }
    // 未指定系统浏览器时，Playwright 仍可直接启动其自带的 Chromium。启动失败会抛错。
    if (!playwright && inCI(env)) throw new Error('CI 必须安装 Chrome/Chromium 并运行成员页浏览器测试');
}
