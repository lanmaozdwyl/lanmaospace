import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css = readFileSync(new URL('../lib/ui/tokens.css', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
const shared = ['font', 'text-size', 'line-height', 'space-1', 'space-2', 'space-3', 'space-4',
    'radius-control', 'radius-panel'];
const colors = ['bg', 'surface', 'text', 'muted', 'border', 'primary', 'on-primary', 'focus'];
const auto = 'html:not([data-theme])';
const dark = 'html[data-theme="dark"]';
const papers = ['parchment', 'green', 'white', 'dark'].map(name => `html[data-reader-theme="${name}"]`);

// 只读本文件的扁平声明块。系统媒体查询与属性冲突时的实际级联另用浏览器检查。
const rules = new Map();
for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const tokens = {};
    for (const line of body.split(';').map(s => s.trim()).filter(Boolean)) {
        const match = line.match(/^--lm-([\w-]+)\s*:\s*(.+)$/s);
        assert.ok(match, `只能声明 --lm-* 变量，发现 ${line}`);
        const [, key, value] = match;
        assert.ok(!Object.hasOwn(tokens, key), `重复声明 --lm-${key}`);
        tokens[key] = value.trim();
    }
    assert.ok(!rules.has(selector.trim()), `重复规则 ${selector.trim()}`);
    rules.set(selector.trim(), tokens);
}

function requireTokens(tokens, keys) {
    for (const key of keys) assert.ok(tokens?.[key], `缺少 --lm-${key}`);
}

function luminance(hex) {
    assert.match(hex, /^#[0-9a-f]{6}$/i, '色板使用不透明的六位十六进制 sRGB 颜色');
    const [r, g, b] = hex.slice(1).match(/../g).map(channel => {
        const c = parseInt(channel, 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function checkPalette(tokens) {
    requireTokens(tokens, [...colors, 'shadow']);
    function check(foreground, background, minimum) {
        const ratio = contrast(tokens[foreground], tokens[background]);
        assert.ok(ratio >= minimum, `--lm-${foreground} / --lm-${background} 为 ${ratio}，至少需 ${minimum}`);
    }
    for (const surface of ['bg', 'surface']) {
        for (const ink of ['text', 'muted', 'primary']) check(ink, surface, 4.5);
        for (const edge of ['focus', 'border']) check(edge, surface, 3);
    }
    check('on-primary', 'primary', 4.5);
    check('focus', 'primary', 3);
}

test('根节点提供全部界面变量，纸张规则在站点主题之后', () => {
    const selectors = [...rules.keys()];
    assert.deepEqual(new Set(selectors), new Set([':root', auto, dark, ...papers]));
    const lastSite = Math.max(selectors.indexOf(auto), selectors.indexOf(dark));
    for (const paper of papers) assert.ok(selectors.indexOf(paper) > lastSite, paper);
    const root = rules.get(':root');
    requireTokens(root, shared);
    assert.match(root.font, /sans-serif/);
    assert.equal(root['text-size'], '1rem');
    assert.ok(Number(root['line-height']) >= 1.5);
    for (const name of shared.slice(3)) assert.match(root[name], /^[1-9]\d*px$/);
});

test('未手动选择时才自动切深色，自动与手动深色色板一致', () => {
    assert.match(css, /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*html:not\(\[data-theme\]\)\s*\{[^{}]+\}\s*\}/);
    assert.deepEqual(rules.get(auto), rules.get(dark));
});

for (const selector of [':root', dark, ...papers]) {
    test(`${selector} 的色板完整，文字、边界及焦点达到对比度要求`, () => {
        checkPalette(rules.get(selector));
    });
}

test('缺变量和低对比度均能报错，临界值不先四舍五入', () => {
    const palette = rules.get(':root');
    const incomplete = {...palette};
    delete incomplete.focus;
    assert.throws(() => checkPalette(incomplete), /缺少 --lm-focus/);
    assert.equal(contrast('#000000', '#ffffff'), 21);
    assert.throws(() => checkPalette({...palette, muted: '#777777', bg: '#ffffff'}), /--lm-muted \/ --lm-bg/);
    assert.throws(() => checkPalette({...palette, 'on-primary': palette.primary}), /--lm-on-primary/);
    assert.throws(() => checkPalette({...palette, focus: palette.surface}), /--lm-focus/);
});
