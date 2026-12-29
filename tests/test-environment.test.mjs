import test from 'node:test';
import assert from 'node:assert/strict';
import {basename, join, resolve} from 'node:path';
import {existsSync, readFileSync} from 'node:fs';
import {findChrome, runAppUpdatePolicy} from '../scripts/test-environment.mjs';

const missing = {error: Object.assign(new Error('command not found'), {code: 'ENOENT'}), status: null};
const stub = {status: 1, stderr: 'Unable to locate a Java Runtime that supports javac.'};

function simulate(overrides = {}, env = {}, platform = 'darwin') {
    const calls = [];
    const result = runAppUpdatePolicy({env, platform, spawn(file, args) {
        calls.push([file, ...args]);
        const name = basename(file);
        const step = args[0] === '-version' ? name : name === 'javac' ? 'compile' : 'execute';
        return overrides[step] ?? {
            javac: {status: 0, stdout: 'javac 17.0.11'},
            java: {status: 0, stderr: 'openjdk version "17.0.11"'},
            compile: {status: 0},
            execute: {status: 0, stdout: 'AppUpdatePolicy OK'},
        }[step];
    }});
    return {result, calls};
}

test('本地缺少命令或 macOS 启动器找不到 Java 时说明原因并在编译前跳过', () => {
    for (const name of ['javac', 'java']) {
        for (const [probe, reason] of [[missing, /找不到/], [stub, /macOS 占位/]]) {
            const {result, calls} = simulate({[name]: probe});
            assert.match(result.skip, reason);
            assert.ok(result.skip.includes(name));
            assert.ok(calls.every(([, arg]) => arg === '-version'));
        }
    }
    assert.throws(() => simulate({javac: stub}, {}, 'linux'), /javac -version 失败/);
});

test('旧编译器或运行时给出版本，显式 JAVA_HOME 和 CI 下均不能跳过', () => {
    const oldCompiler = {javac: {status: 0, stderr: 'javac 1.8.0_422'}};
    const oldRuntime = {java: {status: 0, stderr: 'java version "11.0.2"'}};
    assert.match(simulate(oldCompiler).result.skip, /javac 1\.8\.0 版本不足/);
    assert.match(simulate(oldRuntime).result.skip, /java 11\.0\.2 版本不足/);
    for (const env of [{CI: 'true'}, {GITHUB_ACTIONS: 'true'}, {JAVA_HOME: 'invalid home'}]) {
        for (const probe of [{javac: missing}, {java: missing}, {javac: stub}, oldCompiler, oldRuntime]) {
            assert.throws(() => simulate(probe, env), /JAVA_HOME|CI 环境/);
        }
    }
    assert.throws(() => simulate({}, {JAVA_HOME: ''}), /JAVA_HOME 为空/);
});

test('JDK 17 和更新版本均先探测两个工具，使用指定目录编译并开启 Java 断言', () => {
    const home = 'test jdk';
    for (const probe of [{}, {javac: {status: 0, stdout: 'javac 21'}, java: {status: 0, stderr: 'java version "21.0.5"'}}]) {
        const {result, calls} = simulate(probe, {JAVA_HOME: home});
        assert.equal(result.stdout, 'AppUpdatePolicy OK');
        const compiler = join(home, 'bin', 'javac');
        const runtime = join(home, 'bin', 'java');
        assert.deepEqual(calls.slice(0, 2), [[compiler, '-version'], [runtime, '-version']]);
        assert.deepEqual(calls[2].slice(0, 6), [compiler, '--release', '17', '-encoding', 'UTF-8', '-d']);
        const dest = calls[2][6];
        assert.deepEqual(calls[3], [runtime, '-ea', '-cp', dest, 'space.lanmao.app.AppUpdatePolicyTest']);
        assert.equal(existsSync(dest), false);
    }
});

test('异常探测、无法识别的版本、实际编译阶段或断言阶段报错均不得跳过', () => {
    assert.throws(() => simulate({javac: {status: 1, stderr: 'unexpected error'}}), /unexpected error/);
    assert.throws(() => simulate({java: {status: 0, stderr: 'unknown'}}), /无法识别 java/);
    assert.throws(() => simulate({java: {error: new Error('timeout')}}), /timeout/);
    assert.throws(() => simulate({compile: {status: 1, stderr: 'syntax error'}}), /syntax error/);
    assert.throws(() => simulate({compile: missing}), /编译 AppUpdatePolicyTest 失败/);
    assert.throws(() => simulate({execute: {status: 1, stderr: 'AssertionError'}}), /AssertionError/);
});

test('自动发现系统和用户的 macOS Chrome / Chromium 应用，或 PATH 中的可执行文件', () => {
    const home = resolve('fixture');
    const bin = resolve('tools');
    const options = {platform: 'darwin', env: {PATH: bin}, home};
    for (const file of [join('/Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
        join(home, 'Applications', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'), join(bin, 'chromium')]) {
        const available = candidate => candidate === file;
        assert.equal(findChrome({...options, available}), file);
        assert.equal(findChrome({...options, available, playwright: true}), file);
    }
});

test('显式浏览器变量按入口优先，兼容含空格路径和命令名，错误不回退', () => {
    const bin = resolve('tools');
    const env = {PATH: bin, LANMAO_CHROME_BIN: join(bin, 'Google Chrome'), CHROME_BIN: 'chromium'};
    const available = file => [env.LANMAO_CHROME_BIN, join(bin, 'chromium')].includes(file);
    assert.equal(findChrome({env, platform: 'linux', available}), env.LANMAO_CHROME_BIN);
    assert.equal(findChrome({env, platform: 'linux', available, playwright: true}), join(bin, 'chromium'));
    for (const key of ['LANMAO_CHROME_BIN', 'CHROME_BIN']) {
        for (const value of ['', join(bin, 'missing'), 'invalid']) {
            const bad = {PATH: bin, [key]: value};
            assert.throws(() => findChrome({env: bad, available}), new RegExp(key));
            assert.throws(() => findChrome({env: bad, available, playwright: true}), new RegExp(key));
        }
    }
    assert.throws(() => findChrome({env: {CHROME_BIN: bin + '/..'}}), /CHROME_BIN/);
});

test('无系统浏览器仅允许本地成员页跳过，CI 强制执行，Playwright 仍可自行启动', () => {
    const available = () => false;
    assert.equal(findChrome({env: {}, available}), undefined);
    for (const env of [{CI: '1'}, {GITHUB_ACTIONS: 'true'}]) {
        assert.throws(() => findChrome({env, available}), /CI 必须安装/);
        assert.equal(findChrome({env, available, playwright: true}), undefined);
    }
});

test('Cloudflare Pages 静态构建环境缺工具时允许跳过，显式错配与普通/Actions 严格 CI 仍须报错', () => {
    const available = () => false;
    const cfEnv = {CI: 'true', CF_PAGES: '1'};
    for (const probe of [{javac: missing}, {java: stub}, {javac: {status: 0, stderr: 'javac 11.0.2'}}]) {
        assert.match(simulate(probe, cfEnv).result.skip, /安卓更新测试需要 JDK 17\+/);
    }
    assert.equal(findChrome({env: cfEnv, available}), undefined);
    assert.equal(findChrome({env: cfEnv, available, playwright: true}), undefined);

    // 同一 CF_PAGES 下，显式配置错误及真实编译/执行失败仍必须抛错
    assert.throws(() => simulate({javac: missing}, {...cfEnv, JAVA_HOME: 'invalid home'}), /JAVA_HOME/);
    assert.throws(() => simulate({compile: {status: 1, stderr: 'syntax error'}}, cfEnv), /syntax error/);
    assert.throws(() => simulate({execute: {status: 1, stderr: 'AssertionError'}}, cfEnv), /AssertionError/);
    for (const key of ['CHROME_BIN', 'LANMAO_CHROME_BIN']) {
        assert.throws(() => findChrome({env: {...cfEnv, [key]: ''}, available}), new RegExp(key));
        assert.throws(() => findChrome({env: {...cfEnv, [key]: join(resolve('tools'), 'missing')}, available}), new RegExp(key));
    }

    // CF_PAGES 为假值或处于 GitHub Actions 下，仍按严格 CI 强制报错
    for (const strictEnv of [{CI: 'true', CF_PAGES: '0'}, {CI: 'true', CF_PAGES: 'false'}, {CI: 'true', CF_PAGES: '1', GITHUB_ACTIONS: 'true'}]) {
        assert.throws(() => simulate({javac: missing}, strictEnv), /CI 环境/);
        assert.throws(() => findChrome({env: strictEnv, available}), /CI 必须安装/);
    }
});

test('Website checks 明确 JDK、Node、隔离浏览器、发布严审门禁与 Android 同步校验', () => {
    const workflow = readFileSync(new URL('../.github/workflows/checks.yml', import.meta.url), 'utf8');
    const checks = workflow.split('\n  deploy-pages:')[0];
    assert.match(workflow, /actions\/setup-java@[\da-f]{40}/);
    assert.match(workflow, /distribution:\s*temurin[\s\S]*java-version:\s*['"]17['"]/);
    assert.match(workflow, /actions\/setup-python@[\da-f]{40}[\s\S]*python-version:\s*['"]3\.12['"]/);
    assert.match(workflow, /actions\/setup-node@[\da-f]{40}[\s\S]*node-version:\s*['"]24['"]/);
    assert.match(workflow, /playwright@1\.62\.1/);
    assert.match(workflow, /playwright[\s\S]*install --with-deps chromium/);
    assert.match(workflow, /PLAYWRIGHT_MODULE/);
    assert.match(workflow, /CHROME_BIN/);
    assert.equal((checks.match(/node scripts\/build\.mjs/g) || []).length, 1);
    assert.doesNotMatch(checks, /node scripts\/check\.mjs/);
    assert.match(checks, /node scripts\/verify-browser\.mjs/);
    assert.match(checks, /node scripts\/verify-space-release-gate\.mjs dist .* --strict-cache/);
    assert.match(checks, /node scripts\/sync-android-web\.mjs/);
    assert.match(checks, /node scripts\/verify-android-sync\.mjs/);
    assert.match(checks, /test -x "\$CHROME_BIN"/);
    // 全链路只构建一次：deploy-pages 复用 checks 已通过全部测试的 dist，不重新构建。
    // 重新构建会让"测过的包"和"上线的包"变成两份。
    assert.equal((workflow.match(/node scripts\/build\.mjs/g) || []).length, 1, '全链路只允许构建一次');
    assert.match(workflow, /actions\/upload-artifact@[\da-f]{40}[\s\S]*name: lanmaospace-dist[\s\S]*path: dist/, 'checks 必须上传已通过测试的 dist');
    assert.match(workflow, /actions\/download-artifact@[\da-f]{40}[\s\S]*name: lanmaospace-dist[\s\S]*path: dist/, 'deploy-pages 必须下载同一份 dist');
    assert.doesNotMatch(workflow.split('\n  deploy-pages:')[1], /node scripts\/build\.mjs/, 'deploy-pages 不得重新构建');
    assert.match(workflow, /wrangler@\d+\.\d+\.\d+/, 'wrangler 必须锁到精确版本，不能只写 wrangler@4');
    assert.match(workflow, /PGLITE_MODULE=.*node tests\/permissions\.test\.mjs/);
    assert.match(workflow, /needs: checks/);
    assert.match(workflow, /paths-ignore:[\s\S]*- '\*\*\/\*\.md'\s*\n\s*- '!content\/\*\*'/m, 'paths-ignore 必须通过 !content/** 放行公开手记源码');
});
