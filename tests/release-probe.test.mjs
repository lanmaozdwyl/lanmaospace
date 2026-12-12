import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {TESTS, testArgs, jobs} from '../scripts/test-list.mjs';
import {mapLimited, readProbe} from '../scripts/release-probe.mjs';
import {probeAsset, releaseAssets} from '../scripts/verify-live.mjs';

const pause = async () => {};
const hash = data => createHash('sha256').update(data).digest('hex');
const script = {path: 'reader.js', hash: hash('let a;\n')};
const js = (text = 'let a;\r\n') => new Response(text, {headers: {'Content-Type': 'application/javascript'}});
const check = (asset, fetchImpl) => probeAsset(asset, {fetchImpl, pause, site: 'https://fixture.invalid'});

test('验收清单包含阅读手势、划线、离线页和所有运行模块，无密钥配置、服务端文件和重复项', async () => {
    const assets = await releaseAssets();
    const files = new Set(assets.map(a => a.path));
    const sdk = JSON.parse(readFileSync(new URL('../lib/vendor/vendor.json', import.meta.url), 'utf8'));
    assert.equal(files.size, assets.length);
    for (const path of ['reader-gesture.js', 'reader-highlight.js', 'auth.css', 'lib/ambient-blob-cache.mjs',
            'lib/space-md.mjs', 'lib/workers/reader-worker.mjs', 'pdf.worker.mjs', 'offline.html', '404.html',
            'config/version.json', sdk.bundle.file]) assert.ok(files.has(path), path);
    for (const path of ['memo-config.js', '_worker.js', 'lib/pdf.worker.mjs', 'scripts/verify-live.mjs']) {
        assert.equal(files.has(path), false);
    }
    assert.ok(assets.find(item => item.path === 'reader.html').markers.some(s => /reader\.js\?v=/.test(s)));
});

test('网关暂时错误、下载中途断开都重试；重试后校验实际内容', async () => {
    let requests = 0;
    const result = await check(script, async () => {
        if (++requests === 1) return new Response('unavailable', {status: 503});
        if (requests === 2) return {ok: true, status: 200, async text() { throw new Error('body interrupted'); }};
        return js();
    });
    assert.equal(requests, 3);
    assert.equal(result.state, 'match');
    assert.equal((await check(script, () => js('旧版本'))).state, 'stale');
    assert.equal((await check(script, () => new Response('let a;\n'))).state, 'stale', '哈希一致但脚本类型错误也不能放行');
});

test('持续网关故障、限流或无权限无法确认上线，缺失文件单独报告；不重试长时间限流', async () => {
    for (const [status, expected, calls] of [[502,'unverified',3], [429,'unverified',1], [403,'unverified',1], [404,'stale',1]]) {
        let requests = 0;
        const result = await check(script, () => {
            requests++;
            return new Response('', {status, headers: status === 429 ? {'Retry-After': '120'} : {}});
        });
        assert.equal(result.state, expected);
        assert.equal(requests, calls);
        assert.ok(result.detail.includes(String(status)));
    }
});

test('读取响应体也有截止时间，总预算用尽后不再发请求', async () => {
    const abort = new AbortController();
    abort.abort();
    let attempts = 0;
    const get = signal => {
        attempts++;
        return {status: 200, text: () => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), {once: true});
        })};
    };
    await assert.rejects(readProbe(get, r => r.text(), {timeouts: [5, 5], pause}), {name: 'AbortError'});
    assert.equal(attempts, 2);
    await assert.rejects(readProbe(get, r => r.text(), {signal: abort.signal}), {name: 'AbortError'});
    assert.equal(attempts, 2);
});

test('HTML 必须满足脚本版本、缓存和登录页 CSP，音频必须逐字节验证', async () => {
    const page = {path: 'login.html', markers: ['login-form','login.js?v=2']};
    const pageHeaders = {'content-type': 'text/html', 'cache-control': 'public, max-age=300, no-cache',
        'content-security-policy': "default-src 'self'; script-src 'self';"};
    const markup = 'login-form login.js?v=2';
    for (const [body, override, expected] of [[markup,{},'match'], ['login-form login.js?v=1',{},'stale'],
        [markup,{'cache-control': 'public'},'stale'], [markup,{'content-security-policy': "script-src *"},'stale']]) {
        const result = await check(page, () => new Response(body, {headers: {...pageHeaders, ...override}}));
        assert.equal(result.state, expected);
    }
    const asset = {path: 'audio/example.mp3', audio: {bytes: 3, sha256: hash('abc')}};
    const sound = value => check(asset, () => new Response(value, {headers: {'Content-Type': 'audio/mpeg'}}));
    assert.equal((await sound('abc')).state, 'match');
    assert.equal((await sound('acb')).state, 'stale');
});

test('受限并发按清单顺序汇总，任何时刻不超过指定上限', async () => {
    let active = 0, peak = 0;
    const order = await mapLimited([4,3,2,1,0], 2, async item => {
        active++;
        peak = Math.max(peak, active);
        await new Promise(resolve => setImmediate(resolve));
        active--;
        return item;
    });
    assert.deepEqual(order, [4,3,2,1,0]);
    assert.equal(peak, 2);
});

test('构建与本地测试运行同一份清单，只有独立的 PostgreSQL 检查例外', () => {
    const expected = readdirSync(new URL('./', import.meta.url))
        .filter(name => name.endsWith('.test.mjs') && name !== 'permissions.test.mjs')
        .map(name => 'tests/' + name).sort();
    assert.deepEqual([...TESTS].sort(), expected);
    assert.deepEqual(testArgs().filter(x => x.endsWith('.test.mjs')).sort(), expected);
    assert.ok(jobs >= 1 && jobs <= 4);
});
