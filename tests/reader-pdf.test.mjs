import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const compat = read('lib/pdf-compat.mjs');
const reader = read('reader.js');
const engine = read('lib/pageflipopen/pageflipopen.js');
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('PDF 兼容代码在页面和 Worker 都能独立加载，只补缺失的接口', async () => {
    const worker = read('pdf.worker.mjs');
    const path = reader.match(/import\('\.\/(lib\/pdf-compat\.mjs\?v=\w+)'\)/)?.[1];
    assert.ok(path);
    assert.ok(worker.includes('import "./' + path + '"'));
    for (const sandbox of [{}, {window: {}}]) {
        const context = vm.createContext(sandbox);
        vm.runInContext(`
            delete Promise.withResolvers;
            delete Array.prototype.at;
            delete Object.getPrototypeOf(Uint8Array.prototype).at;
        ` + compat, context);
        const first = vm.runInContext('Promise.withResolvers', context);
        const task = vm.runInContext('Promise.withResolvers()', context);
        task.resolve(42);
        assert.equal(await task.promise, 42);
        const failed = vm.runInContext('Promise.withResolvers()', context);
        failed.reject(new Error('cancelled'));
        await assert.rejects(Promise.resolve(failed.promise), /cancelled/);
        assert.equal(vm.runInContext('[1, 2, 3].at(-2)', context), 2);
        assert.equal(vm.runInContext('new Uint16Array([1, 3]).at(-1)', context), 3);
        assert.equal(vm.runInContext('new Uint8Array([1]).at(-2)', context), undefined);
        assert.equal(vm.runInContext('Object.keys(Array.prototype).includes("at")', context), false);
        vm.runInContext(compat, context);
        assert.equal(vm.runInContext('Promise.withResolvers', context), first);
    }
});

test('脚本下载完成但没有注册 PDF 构造函数时停止加载，允许手动重试', async () => {
    const scripts = [];
    const context = vm.createContext({
        window: {}, setTimeout, clearTimeout,
        document: {
            createElement: () => ({remove() { this.removed = true; }}),
            head: {append(script) { scripts.push(script); }},
        },
    });
    vm.runInContext(compat + reader.slice(reader.indexOf('    let pageFlipOpenLoading'), reader.indexOf('    function destroyOpenPageFlip(')), context);
    const attempt = context.ensurePageFlipOpen();
    assert.equal(context.ensurePageFlipOpen(), attempt);
    await nextTurn();
    scripts[0].onload();
    await assert.rejects(Promise.resolve(attempt), /无法运行/);
    assert.equal(scripts.length, 1);
    assert.ok(scripts[0].removed);
    const retry = context.ensurePageFlipOpen();
    await nextTurn();
    context.window.PageFlipOpen = class {};
    scripts[1].onload();
    await retry;
    assert.equal(scripts.length, 2);
});

function canvasFixture(memory) {
    const drawn = [];
    const frames = [];
    const canvas = {
        style: {},
        getContext: () => ({clearRect() {}, drawImage(image, x, y, width, height) {
            drawn.push(image.page);
            frames.push({x, y, width, height});
        }}),
        remove() { this.removed = true; },
    };
    const context = vm.createContext({
        window: {navigator: {deviceMemory: memory}, innerWidth: 390, devicePixelRatio: 4},
        document: {createElement: () => canvas}, TOOLBAR_HEIGHT: 44, BOOK_PADDING: 0.88,
    });
    const limitCode = engine.slice(engine.indexOf('  function pdfRenderLimits('), engine.indexOf('  var Loader2 = class'));
    const canvasCode = engine.slice(engine.indexOf('  var CanvasAnimator = class'), engine.indexOf('  // src/modules/animator.js'));
    vm.runInContext(limitCode + canvasCode, context);
    const container = {clientWidth: 390, clientHeight: 844, appendChild() {}};
    const animator = new context.CanvasAnimator(container, {onError: error => assert.fail(error)});
    return {animator, canvas, drawn, context, container, frames};
}

test('首张 PDF 页面解码过程中横屏，绘制时按最新窗口等比居中', async () => {
    const {animator, canvas, container, frames} = canvasFixture(2);
    animator.setLoader({getTexture: async () => ({image: {page: 1, width: 700, height: 1000}})});
    const painted = animator.buildScene({pageWidth: 350, pageHeight: 500}, 'single', 1, 307);
    container.clientWidth = 844;
    container.clientHeight = 390;
    assert.equal(await painted, true);
    const frame = frames[0];
    assert.ok(frame.x > 0 && frame.y > 0);
    assert.ok(Math.abs(frame.width / frame.height - 0.7) < 1e-6);
    assert.ok(Math.abs(2 * frame.x + frame.width - canvas.width) < 1e-6);
    assert.ok(Math.abs(2 * frame.y + frame.height - canvas.height) < 1e-6);
    animator.destroy();
});

test('低内存 PDF 在普通翻页时仅提交最后目标，屏幕旋转和退出不会复活旧画面', async () => {
    const {animator, canvas, drawn, context} = canvasFixture(2);
    assert.equal(context.pdfRenderLimits().low, true);
    assert.equal(context.pdfDisplayRatio(390, 800), 1.5);
    assert.ok(context.pdfDisplayRatio(4000, 5000) ** 2 * 4000 * 5000 <= 2 * 1024 * 1024 + 1);
    const waiting = new Map();
    const committed = [];
    const dims = {pageWidth: 350, pageHeight: 500};
    animator.setLoader({
        getTexture: page => new Promise(resolve => waiting.set(page, () => resolve({image: {page, width: 700, height: 1000}}))),
        prefetch() {},
    });
    animator.onPageChange(page => committed.push(page));
    const first = animator.buildScene(dims, 'single', 1, 400);
    waiting.get(1)();
    assert.equal(await first, true);
    assert.equal(canvas.width, 585);
    animator.flipTo(2);
    animator.flipTo(20);
    animator.flipTo(399);
    waiting.get(2)();
    await nextTurn();
    assert.equal(waiting.has(20), false);
    waiting.get(399)();
    await nextTurn();
    assert.deepEqual(drawn, [1, 399]);
    assert.deepEqual(committed, [399]);
    const rotated = animator.buildScene(dims, 'single', 399, 400);
    const stale = waiting.get(399);
    const newer = animator.buildScene(dims, 'single', 399, 400);
    stale();
    assert.equal(await rotated, false);
    animator.destroy();
    waiting.get(399)();
    assert.equal(await newer, false);
    assert.deepEqual(drawn, [1, 399]);
    assert.equal(canvas.width, 0);
    assert.equal(canvas.removed, true);
});
