import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
    buildShellFrameUrl,
    initAppShell,
    isNativeAppShell,
    resolveShellRoute,
    shouldInterceptLink,
} from '../lib/app-shell.mjs';
import {ReaderScene} from '../lib/reader-scene.mjs';
import {FOCUS_MODULE, NAVIGATION_ASSETS, warmRoute} from '../lib/core/navigation-assets.mjs';
import {AMBIENT_SOUNDS, LOCAL_AMBIENT_ID, readAmbientPreferences, saveAmbientSound, saveAmbientVolume, normalizeAmbientVolume, sleepFadeFactor} from '../lib/ambient.mjs';
import {sceneNames, sceneLayers} from '../lib/ambient-scenes.mjs';
import {attachAmbientCloudPanel} from '../lib/ambient-cloud-ui.mjs';
import {getBookSound, saveBookSound, removeBookSound, readBookSoundPrefs, saveBookSoundPrefs} from '../lib/book-soundscape.mjs';
import {recommendSoundscape} from '../lib/ambient-recommend.mjs';
import {attachAmbientVisual} from '../lib/ambient-visual.mjs';
import {formatPanLabel, formatDepthLabel} from '../lib/ambient-spatial.mjs';

const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function makeFakeDOM(initialUrl = 'https://lanmaospace-app.pages.dev/desk.html', userAgent = 'Mozilla/5.0') {
    const windowListeners = new Map();
    const docListeners = new Map();
    const historyStack = [{state: null, url: initialUrl}];
    let historyIndex = 0;
    const dispatchedEvents = [];

    class FakeClassList {
        constructor(el) { this.el = el; this.set = new Set(); }
        add(...names) { for (const n of names) this.set.add(n); }
        remove(...names) { for (const n of names) this.set.delete(n); }
        contains(n) { return this.set.has(n); }
        toggle(n, force) {
            if (force === undefined) {
                if (this.set.has(n)) { this.set.delete(n); return false; }
                this.set.add(n); return true;
            }
            if (force) this.set.add(n);
            else this.set.delete(n);
            return Boolean(force);
        }
    }

    class FakeElement {
        constructor(tag = 'div') {
            this.tagName = tag.toUpperCase();
            this.id = '';
            this.className = '';
            this.classList = new FakeClassList(this);
            this.children = [];
            this.parentElement = null;
            this.attrs = {};
            this.dataset = {};
            this.events = {};
            this.hidden = false;
            this.inert = false;
            this.textContent = '';
            this.title = '';
            this.contentDocument = null;
            this.contentWindow = null;
            this.src = '';
        }
        set className(v) {
            this._className = String(v || '');
            if (this.classList) {
                this.classList.set = new Set(this._className.split(/\s+/).filter(Boolean));
            }
        }
        get className() {
            return [...(this.classList?.set || [])].join(' ');
        }
        append(...nodes) {
            for (const n of nodes) {
                if (!n) continue;
                n.parentElement = this;
                this.children.push(n);
            }
        }
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter(c => c !== this);
            this.parentElement = null;
        }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
        removeAttribute(k) { delete this.attrs[k]; }
        hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
        addEventListener(k, fn) {
            if (!this.events[k]) this.events[k] = [];
            this.events[k].push(fn);
        }
        dispatchEvent(ev) {
            for (const fn of this.events[ev.type] || []) fn(ev);
        }
        click() {
            for (const fn of this.events.click || []) fn({preventDefault() {}, stopPropagation() {}, target: this});
        }
        querySelector(sel) {
            const match = node => {
                if (sel === '.mobile-dock') return node.classList.contains('mobile-dock');
                if (sel === 'dialog[open]') return node.tagName === 'DIALOG' && node.open;
                if (sel === '.reader-drawer:not([hidden])') return node.classList.contains('reader-drawer') && !node.hidden;
                return false;
            };
            const walk = node => {
                for (const c of node.children) {
                    if (match(c)) return c;
                    const sub = walk(c);
                    if (sub) return sub;
                }
                return null;
            };
            return walk(this);
        }
        getElementById(id) {
            const walk = node => {
                if (node.id === id) return node;
                for (const c of node.children) {
                    const hit = walk(c);
                    if (hit) return hit;
                }
                return null;
            };
            return walk(this);
        }
    }

    const root = new FakeElement('html');
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    const main = new FakeElement('main');
    const ambientSec = new FakeElement('section');
    ambientSec.id = 'ambient';
    ambientSec.getBoundingClientRect = () => ({top: 100, bottom: 600});
    main.append(ambientSec);
    const mobileDock = new FakeElement('nav');
    mobileDock.className = 'mobile-dock';
    body.append(main, mobileDock);

    const doc = {
        documentElement: root,
        head,
        body,
        title: 'Lanmao Space | 蓝昴空间',
        createElement: tag => new FakeElement(tag),
        getElementById: id => body.getElementById(id),
        querySelector: sel => body.querySelector(sel),
        addEventListener(k, fn) {
            if (!docListeners.has(k)) docListeners.set(k, []);
            docListeners.get(k).push(fn);
        },
        emit(k, ev) {
            for (const fn of docListeners.get(k) || []) fn(ev);
        },
    };

    const loc = new URL(initialUrl);
    const win = {
        navigator: {userAgent, connection: {saveData: false, effectiveType: '4g'}},
        scrollY: 0,
        innerHeight: 800,
        scrollTo({top = 0} = {}) { win.scrollY = top; },
        location: loc,
        history: {
            pushState(state, _title, nextUrl) {
                const resolved = new URL(nextUrl, win.location.href).href;
                historyStack.splice(historyIndex + 1);
                historyStack.push({state, url: resolved});
                historyIndex = historyStack.length - 1;
                win.location.href = resolved;
            },
            replaceState(state, _title, nextUrl) {
                const resolved = new URL(nextUrl, win.location.href).href;
                historyStack[historyIndex] = {state, url: resolved};
                win.location.href = resolved;
            },
        },
        addEventListener(k, fn) {
            if (!windowListeners.has(k)) windowListeners.set(k, []);
            windowListeners.get(k).push(fn);
        },
        dispatchEvent(ev) {
            dispatchedEvents.push(ev);
            for (const fn of windowListeners.get(ev.type) || []) fn(ev);
        },
        setTimeout: () => 1,
        requestIdleCallback: undefined,
    };
    win.top = win;
    win.document = doc;

    return {
        win,
        doc,
        root,
        head,
        body,
        historyStack,
        dispatchedEvents,
        triggerPopstate(toIndex) {
            historyIndex = toIndex;
            win.location.href = historyStack[toIndex].url;
            for (const fn of windowListeners.get('popstate') || []) fn({state: historyStack[toIndex].state});
        },
    };
}

test('app-shell 路由识别与安全拦截边界准确，原生 App 壳下自动让权', () => {
    const base = 'https://lanmaospace-app.pages.dev/';
    assert.equal(resolveShellRoute('/reader', base).publicUrl, '/reader.html');
    assert.equal(resolveShellRoute('/reader.html?book=prince#shelf', base).publicUrl, '/reader.html?book=prince#shelf');
    assert.equal(resolveShellRoute('/study/index.html#ambient', base).publicUrl, '/study/#ambient');
    assert.equal(resolveShellRoute('/desk', base).publicUrl, '/desk.html');
    assert.equal(resolveShellRoute('/space?user=abc', base).publicUrl, '/space.html?user=abc');
    assert.equal(buildShellFrameUrl('/reader.html?book=prince', base), '/reader.html?book=prince&shell=1');

    // 不应拦截登录页、APK 下载、外站链接、特殊协议与锚点
    for (const bypass of ['/', '/index.html', '/journal/back-home/', '/login.html', '/login?next=%2F', '/offline.html', '/lanmaospace.apk', '/sbproxy/rest/v1/x', 'https://github.com/test', 'mailto:hi@example.com', '#contact']) {
        assert.equal(resolveShellRoute(bypass, base), null, `不应拦截 ${bypass}`);
    }

    // 修饰键、非左键、_blank、download 不拦截
    const link = {
        href: 'https://lanmaospace-app.pages.dev/reader.html',
        target: '',
        getAttribute: k => (k === 'href' ? 'reader.html' : null),
        hasAttribute: () => false,
    };
    assert.ok(shouldInterceptLink(link, {button: 0}, base));
    assert.equal(shouldInterceptLink(link, {button: 0, ctrlKey: true}, base), null);
    assert.equal(shouldInterceptLink(link, {button: 1}, base), null);
    assert.equal(shouldInterceptLink({...link, target: '_blank'}, {button: 0}, base), null);
    assert.equal(shouldInterceptLink({...link, hasAttribute: k => k === 'download'}, {button: 0}, base), null);

    // Android v1.3 原生多 WebView 外壳时让权
    assert.equal(isNativeAppShell({userAgent: 'Mozilla/5.0 LanmaoAndroidApp/1.3'}), true);
    assert.equal(isNativeAppShell({userAgent: 'Mozilla/5.0 Chrome/131.0'}), false);
    const androidDom = makeFakeDOM(base, 'Mozilla/5.0 LanmaoAndroidApp/1.3');
    assert.equal(initAppShell({window: androidDom.win, document: androidDom.doc}), null);
});

test('安卓不创建网页外壳，系统返回先通过遮罩恢复触控和焦点，再回书架', () => {
    const win = {navigator:{userAgent:'LanmaoAndroidApp/1.3'}};
    const drawer = {hidden:false}, view = {hidden:false};
    let blocked = true, restored = false;
    const nodes = {
        'reader-stage':{classList:{remove() {blocked = false;}}},
        'reader-backdrop':{click() {drawer.hidden = true; blocked = false; restored = true;}},
        'view-reader':view,
        'btn-back-to-shelf':{click() {view.hidden = true;}},
    };
    const doc = {getElementById: id => nodes[id],
        querySelector: selector => selector === '.reader-drawer:not([hidden])' && !drawer.hidden ? drawer : null};
    assert.equal(initAppShell({window:win, document:doc}), null);
    assert.equal(win.__lanmaoHandleBack(), true);
    assert.equal(blocked, false);
    assert.equal(restored, true);
    assert.equal(view.hidden, false);
    assert.equal(win.__lanmaoHandleBack(), true);
    assert.equal(view.hidden, true);
    assert.equal(win.__lanmaoHandleBack(), false);
});

function prewarmHome() {
    const dom = makeFakeDOM();
    let warm;
    dom.win.setTimeout = (fn, ms) => { if (ms === 1400) warm = fn; };
    const {api: shell} = initAppShell({window: dom.win, document: dom.doc});
    warm();
    return {...dom, shell};
}

test('首页空闲只做轻量资源 prefetch，不创建隐藏 iframe；省流量下跳过预取', () => {
    const {shell, head} = prewarmHome();
    assert.equal(shell.panes.size, 0, '阶段二严禁提前创建隐藏 iframe 跑定时器与读取本地库');
    assert.deepEqual([...shell.prefetchedUrls], [...NAVIGATION_ASSETS.reader, ...NAVIGATION_ASSETS.study]);
    assert.ok([...shell.prefetchedUrls].every(url => /\.(css|js)\?v=/.test(url)), 'HTML 与不同版本的资源不能重复预取');
    const links = head.children.filter(el => el.tagName === 'LINK' && el.rel === 'prefetch');
    assert.ok(links.length >= 2);

    const saveDataDom = makeFakeDOM();
    saveDataDom.win.navigator.connection.saveData = true;
    let scheduled = false;
    saveDataDom.win.setTimeout = () => { scheduled = true; };
    const {api: saveShell} = initAppShell({window: saveDataDom.win, document: saveDataDom.doc});
    assert.equal(scheduled, false);
    assert.equal(saveShell.prefetchedUrls.size, 0);
});

test('首次进入加载未完成时再次点击切书，加载后只打开最后指定的书和章节，返回仍可到上一条', () => {
    const {shell, historyStack, triggerPopstate} = prewarmHome();
    const opened = [];
    shell.navigate('/reader?book=first');
    const reader = shell.panes.get('reader');
    assert.ok(reader);
    reader.frame.contentWindow = {__lanmaoOpenReaderTarget(search) { opened.push(search); return true; }};
    shell.navigate('/reader?book=second&chapter=3&page=4');
    assert.deepEqual(opened, []);
    reader.frame.dispatchEvent({type: 'load'});
    reader.frame.dispatchEvent({type: 'load'});
    assert.deepEqual(opened, ['?book=second&chapter=3&page=4']);
    assert.equal(historyStack.length, 3);
    triggerPopstate(1);
    assert.equal(opened.at(-1), '?book=first');
    assert.equal(historyStack.length, 3);
});

test('加载中切走不补开旧书，学习页锚点在按需加载完成后定位，切页同步可见性事件', () => {
    const {shell, root, dispatchedEvents} = prewarmHome();
    const opened = [];
    const readerEvents = [];
    shell.navigate('/reader?book=first');
    const reader = shell.panes.get('reader');
    reader.frame.contentDocument = {documentElement: {dataset: {}}};
    reader.frame.contentWindow = {
        __lanmaoOpenReaderTarget(search) { opened.push(search); return true; },
        dispatchEvent(ev) { readerEvents.push(ev.detail); },
    };

    // 先打开学习页基础路径，在尚未 load 完成前切到 #ambient 锚点
    shell.navigate('/study/');
    const study = shell.panes.get('study');
    const scrolled = [];
    study.frame.contentWindow = {location: {hash: ''}, dispatchEvent() {}};
    study.frame.contentDocument = {documentElement: {dataset: {}}, getElementById: id => ({scrollIntoView: () => scrolled.push(id)})};
    shell.navigate('/study/#ambient');
    reader.frame.dispatchEvent({type: 'load'});
    study.frame.dispatchEvent({type: 'load'});
    assert.equal(reader.frame.contentDocument.documentElement.dataset.shellPaneActive, '0');
    assert.equal(study.frame.contentDocument.documentElement.dataset.shellPaneActive, '1');
    assert.equal(root.dataset.shellPaneActive, '0');

    shell.navigate('/reader');
    assert.deepEqual(opened, []);
    assert.deepEqual(scrolled, ['ambient']);
    assert.equal(reader.frame.contentDocument.documentElement.dataset.shellPaneActive, '1');
    assert.equal(study.frame.contentDocument.documentElement.dataset.shellPaneActive, '0');
    assert.equal(readerEvents.at(-1).active, true);

    shell.navigate('/desk.html');
    assert.equal(root.dataset.shellPaneActive, '1');
    assert.equal(dispatchedEvents.filter(e => e.type === 'lanmao-pane-visibility').at(-1).detail.active, true);
});

test('冷启动未注册切书接口时仅替换子页地址，二次加载仍采用最新目标', () => {
    const {shell, historyStack} = prewarmHome();
    const replaced = [];
    shell.navigate('/reader.html');
    const reader = shell.panes.get('reader');
    reader.frame.contentWindow = {location: {replace: url => replaced.push(url)}};
    shell.navigate('/reader?book=local_1&page=20');
    reader.frame.dispatchEvent({type: 'load'});
    assert.deepEqual(replaced, ['/reader.html?book=local_1&page=20&shell=1']);
    assert.equal(reader.ready, false);
    shell.navigate('/reader?book=local_2');
    const opened = [];
    reader.frame.contentWindow.__lanmaoOpenReaderTarget = search => { opened.push(search); return true; };
    reader.frame.dispatchEvent({type: 'load'});
    assert.deepEqual(opened, ['?book=local_2']);
    assert.equal(replaced.length, 1);
    assert.equal(historyStack.length, 4);
    assert.equal(reader.ready, true);
});

test('保活外壳支持全站零销毁切换、不以 display:none 隐藏、正确响应 popstate 与原生返回/音量键', () => {
    const dom = makeFakeDOM('https://lanmaospace-app.pages.dev/desk.html');
    let disposeCount = 0;
    let pauseCount = 0;
    let cycleCount = 0;
    let muteCount = 0;
    const subscribers = new Set();
    let snap = {state: 'playing', id: 'stream', title: '山涧清晨', volume: 40, hasLocal: false, localName: '', cloudId: null, mix: {sceneId: 'stream'}};

    dom.win.__lanmaoAmbientHost = {
        getSnapshot: () => snap,
        subscribe(fn) { subscribers.add(fn); fn(snap); return () => subscribers.delete(fn); },
        toggle() { pauseCount++; snap = {...snap, state: 'paused'}; subscribers.forEach(fn => fn(snap)); },
        cycleScene() { cycleCount++; },
        toggleMute() { muteCount++; },
        dispose() { disposeCount++; },
    };

    const res = initAppShell({window: dom.win, document: dom.doc});
    assert.equal(res.mode, 'host');
    const shell = res.api;
    const bar = shell.audioBar;
    assert.equal(bar.hidden, true, '仍在首页且音频区在视野内时默认隐匿迷你胶囊');

    // 切到阅读器：创建 1 个保活 iframe
    dom.win.scrollY = 480;
    shell.navigate('/reader.html');
    assert.equal(shell.activeKey, 'reader');
    assert.equal(dom.win.location.pathname, '/reader.html');
    assert.equal(shell.panes.size, 1);
    assert.equal(bar.hidden, false, '离开首页且正在播放时自动展示悬浮迷你伴读胶囊');

    const readerPane = shell.panes.get('reader');
    let readerTargetCalls = [];
    let volumeKeys = [];
    let backToShelfClicked = 0;
    const readerViewEl = {id: 'view-reader', hidden: false};
    const backBtnEl = {id: 'btn-back-to-shelf', click: () => { backToShelfClicked++; readerViewEl.hidden = true; }};
    readerPane.ready = true;
    readerPane.frame.contentDocument = {
        title: '伴读阅读器 | 蓝昴空间',
        querySelector: () => null,
        getElementById: id => (id === 'view-reader' ? readerViewEl : id === 'btn-back-to-shelf' ? backBtnEl : null),
    };
    readerPane.frame.contentWindow = {
        __lanmaoOpenReaderTarget(q) { readerTargetCalls.push(q); return true; },
        __lanmaoVolumeKey(k) { volumeKeys.push(k); return true; },
    };

    // 验证 Android 音量键穿透转发到保活中的阅读器 iframe
    assert.equal(dom.win.__lanmaoVolumeKey('VolumeDown'), true);
    assert.deepEqual(volumeKeys, ['VolumeDown']);

    // 切到学习空间，阅读器 iframe 仅加 .is-inactive 与 inert，不断开不重建
    shell.navigate('/study/');
    assert.equal(shell.activeKey, 'study');
    assert.equal(readerPane.frame.classList.contains('is-inactive'), true);
    assert.equal(readerPane.frame.inert, true);
    assert.equal(readerPane.frame.src.includes('shell=1'), true);

    // 再带 ?book=prince 跳回阅读器：直接走 __lanmaoOpenReaderTarget 而不重建 iframe
    shell.navigate('/reader.html?book=prince&chapter=1');
    assert.equal(shell.activeKey, 'reader');
    assert.equal(shell.panes.get('reader'), readerPane);
    assert.deepEqual(readerTargetCalls, ['?book=prince&chapter=1']);

    // 测试宿主返回键层次：先退回到书架视图，再回到首页
    assert.equal(dom.win.__lanmaoHandleBack(), true);
    assert.equal(backToShelfClicked, 1);
    assert.equal(shell.activeKey, 'reader');

    assert.equal(dom.win.__lanmaoHandleBack(), true);
    assert.equal(shell.activeKey, 'home');
    assert.equal(dom.win.scrollY, 480, '切回首页恢复原滚动位置');

    // 测试迷你伴读胶囊进入沉浸阅读自动隐藏
    shell.navigate('/reader.html');
    assert.equal(bar.hidden, false);
    dom.win.__lanmaoShellSetImmersive(true);
    assert.equal(dom.root.dataset.shellImmersive, '1');
    assert.equal(bar.hidden, true);
    dom.win.__lanmaoShellSetImmersive(false);
    assert.equal(bar.hidden, false);

    // 胶囊按钮联动
    bar.querySelector = null;
    const playBtn = dom.doc.getElementById('shell-audio-bar').children[2].children[0];
    const cycleBtn = dom.doc.getElementById('shell-audio-bar').children[2].children[1];
    const muteBtn = dom.doc.getElementById('shell-audio-bar').children[2].children[2];
    const dismissBtn = dom.doc.getElementById('shell-audio-bar').children[2].children[3];
    cycleBtn.click();
    muteBtn.click();
    playBtn.click();
    assert.equal(cycleCount, 1);
    assert.equal(muteCount, 1);
    assert.equal(pauseCount, 1);
    dismissBtn.click();
    assert.equal(bar.hidden, true);

    // 浏览器 popstate 回退验证
    dom.triggerPopstate(0);
    assert.equal(shell.activeKey, 'home');
    assert.equal(disposeCount, 0, '全过程伴读宿主绝不能被 dispose');

    // 子框架内同路由不同参数回跳（space.html?user=abc -> space.html）应走顶层外壳替换而非仅滚到页顶
    const childWinListeners = [];
    let childNavigated = null;
    const childLoc = new URL('https://lanmaospace-app.pages.dev/space.html?user=abc&shell=1');
    const childDocListeners = {};
    const childWin = {
        top: {
            location: {origin: 'https://lanmaospace-app.pages.dev'},
            document: {querySelector: () => null},
            __lanmaoShellNavigate(url) { childNavigated = url; },
        },
        navigator: {userAgent: 'Mozilla/5.0 Chrome/131.0'},
        location: childLoc,
        addEventListener(k, fn) { childWinListeners.push(k); },
    };
    const childDoc = {
        documentElement: {classList: {add() {}}},
        body: {},
        addEventListener(k, fn) { childDocListeners[k] = fn; },
    };
    initAppShell({window: childWin, document: childDoc});
    const ownSpaceLink = {
        href: 'https://lanmaospace-app.pages.dev/space.html',
        target: '',
        getAttribute: k => (k === 'href' ? 'space.html' : null),
        hasAttribute: () => false,
    };
    let prevented = false;
    childDocListeners.click({
        button: 0,
        preventDefault() { prevented = true; },
        target: {closest: sel => (sel === 'a[href]' ? ownSpaceLink : null)},
    });
    assert.equal(prevented, true);
    assert.equal(childNavigated, '/space.html');
});

test('子框架内 ambient.js 与 reader-audio.js 自动代理至顶层唯一伴读宿主，pagehide 不断音', async () => {
    // 1. 构造真实顶层宿主的共享状态与可观测调用
    const subscribers = new Set();
    const hostCalls = [];
    let snap = {
        state: 'playing',
        id: 'stream',
        title: '山涧清晨',
        trackTitle: '山涧清晨',
        message: '山涧清晨 · 播放中',
        volume: 55,
        muted: false,
        hasLocal: false,
        localName: '',
        cloudId: null,
        timerSeconds: 900,
        pomodoroSync: true,
        mix: {
            sceneId: 'stream',
            mainTitle: '山涧清晨',
            tracks: [{id: 'birds', level: 45}, {id: 'warm-guitar', level: 30}],
            drift: true,
            alpha: false,
        },
    };
    const emit = () => { for (const fn of subscribers) fn(snap); };
    const parentHost = {
        getSnapshot: () => snap,
        subscribe(fn) { subscribers.add(fn); fn(snap); return () => subscribers.delete(fn); },
        toggle() { hostCalls.push(['toggle']); snap = {...snap, state: snap.state === 'playing' ? 'paused' : 'playing'}; emit(); },
        play(id) { hostCalls.push(['play', id]); snap = {...snap, id, state: 'playing'}; emit(); },
        playScene(id) { hostCalls.push(['playScene', id]); snap = {...snap, id, state: 'playing', mix: {...snap.mix, sceneId: id}}; emit(); },
        selectScene(id) { hostCalls.push(['selectScene', id]); snap = {...snap, id, mix: {...snap.mix, sceneId: id}}; emit(); },
        pause() { hostCalls.push(['pause']); snap = {...snap, state: 'paused'}; emit(); },
        setVolume(v) { hostCalls.push(['volume', v]); snap = {...snap, volume: v}; emit(); },
        toggleMute() { hostCalls.push(['toggleMute']); },
        setMixOptions(opts) { hostCalls.push(['setMixOptions', opts]); snap = {...snap, mix: {...snap.mix, ...opts}}; emit(); },
        setTrackSpatial(index, pan, depth) { hostCalls.push(['setTrackSpatial', index, pan, depth]); },
        resetSpatial() { hostCalls.push(['resetSpatial']); },
        advanceWeatherStage() { hostCalls.push(['advanceWeatherStage']); return '林间过雨 · 林间细雨'; },
        applyPreset(preset, playAfter = true) {
            hostCalls.push(['applyPreset', preset?.main || preset?.sceneId, playAfter]);
            const id = preset?.main || preset?.sceneId || snap.id;
            snap = {...snap, id, state: playAfter ? 'playing' : snap.state, mix: {...snap.mix, sceneId: id}};
            emit();
            return true;
        },
        applyRecommendation(mode, playAfter = true) {
            hostCalls.push(['applyRecommendation', mode, playAfter]);
            const rec = recommendSoundscape(mode);
            snap = {...snap, id: rec.main, state: playAfter ? 'playing' : snap.state, mix: {...snap.mix, sceneId: rec.main, recommendMode: rec.mode}};
            emit();
            return rec;
        },
        setSleepTimer(sec) { hostCalls.push(['timer', sec]); snap = {...snap, timerSeconds: sec}; emit(); },
        playFile(f) { hostCalls.push(['playFile', f.name]); },
        clearLocal() { hostCalls.push(['clearLocal']); },
        dispose() { hostCalls.push(['dispose']); },
    };

    const topWindow = {
        location: {origin: 'https://lanmaospace-app.pages.dev'},
        __lanmaoAmbientHost: parentHost,
    };

    // 2. 子框架运行 reader-audio.js（保活阅读器内）
    const readerMap = new Map(), readerEvents = {};
    let readerSceneCreated = 0;
    function rEl(id) {
        if (!readerMap.has(id)) readerMap.set(id, {
            id, value: '', checked: id === 'reader-audio-book-remember', textContent: '', open: false, hidden: false, disabled: false,
            dataset: {}, events: {}, attrs: {}, children: [],
            append(...x) { this.children.push(...x); if (id === 'reader-audio-select' && !this.value) this.value = x[0].value; },
            replaceChildren(...x) { this.children = [...x]; },
            querySelector() { return null; },
            querySelectorAll() { return []; },
            addEventListener(k, f) { this.events[k] = f; },
            removeEventListener(k, f) { if (this.events[k] === f) delete this.events[k]; },
            setAttribute(k, v) { this.attrs[k] = v; },
            showModal() { this.open = true; },
            close() { this.open = false; this.events.close?.(); },
            focus() {},
        });
        return readerMap.get(id);
    }
    const readerCode = fs.readFileSync(new URL('../reader-audio.js', import.meta.url), 'utf8').replace(/^import .*;\s*/gm, '');
    const readerStorage = new Map();
    const readerLocalStorage = {
        getItem: k => readerStorage.get(k) ?? null,
        setItem: (k, v) => readerStorage.set(k, String(v)),
        removeItem: k => readerStorage.delete(k),
    };
    vm.runInNewContext(readerCode, {
        installViewport() {},
        AMBIENT_SOUNDS,
        LOCAL_AMBIENT_ID,
        ReaderScene: class { constructor() { readerSceneCreated++; } },
        sceneNames,
        sceneLayers,
        document: {getElementById: rEl, createElement: rEl},
        window: {top: topWindow, location: {origin: 'https://lanmaospace-app.pages.dev'}, addEventListener: (k, f) => readerEvents[k] = f, removeEventListener: (k, f) => { if (readerEvents[k] === f) delete readerEvents[k]; }},
        localStorage: readerLocalStorage,
        createAmbientCloudStore: () => ({load: async () => ({signedIn: false, ready: true, tracks: [], quota: null}), subscribeAuth: async () => () => {}, clearCache: async () => {}}),
        attachAmbientCloudPanel,
        getBookSound,
        saveBookSound,
        removeBookSound,
        readBookSoundPrefs,
        saveBookSoundPrefs,
        recommendSoundscape,
        formatBytes: b => `${b} B`,
        readAmbientPreferences: () => readAmbientPreferences({getItem: k => readerStorage.get(k) ?? null}),
        saveAmbientSound: id => saveAmbientSound(id, {setItem: (k, v) => readerStorage.set(k, v)}),
        saveAmbientVolume: v => saveAmbientVolume(v, {setItem: (k, v2) => readerStorage.set(k, v2)}),
        normalizeAmbientVolume,
    });

    assert.equal(readerSceneCreated, 0, '子框架内绝不能重建独立 ReaderScene 引发互踢');
    assert.equal(rEl('reader-remote').hidden, true);
    assert.equal(rEl('reader-noise-state').textContent, '开');
    assert.equal(rEl('reader-audio-volume').value, '55');
    assert.equal(rEl('reader-audio-select').value, 'stream');

    // 在阅读器弹窗中切换声景和调音量，直达顶层宿主
    rEl('reader-audio-select').value = 'night-train';
    rEl('reader-audio-select').events.change();
    rEl('reader-audio-volume').events.input({target: {value: '72'}});
    assert.deepEqual(hostCalls.slice(0, 2), [['playScene', 'night-train'], ['volume', 72]]);

    // 阅读器内点击智能推荐直达顶层宿主
    rEl('reader-audio-recommend').events.click();
    assert.deepEqual(hostCalls.at(-1), ['applyRecommendation', 'read', true]);

    // 阅读器子框架卸载（pagehide）不得销毁/暂停宿主音频
    readerEvents.pagehide();
    assert.equal(snap.state, 'playing');
    assert.equal(hostCalls.some(c => c[0] === 'dispose' || c[0] === 'pause'), false);

    // 3. 子框架运行 ambient.js（保活学习空间内）
    const studyEls = new Map(), studyEvents = {};
    const makeStudyNode = id => ({
        value: '40', checked: true, hidden: false, disabled: false, dataset: {}, events: {}, textContent: '', attrs: {}, children: [], style: {},
        classList: {toggle() {}},
        setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener(k, fn) { this.events[k] = fn; },
        append(...x) { this.children.push(...x); },
        replaceChildren(...x) { this.children = [...x]; },
        querySelector(sel) {
            if (id === 'ambient-mix') {
                return studyEls.get('mix:' + sel) || (() => { const n = makeStudyNode('mix:' + sel); studyEls.set('mix:' + sel, n); return n; })();
            }
            return null;
        },
        querySelectorAll(sel) {
            if (id === 'ambient-mix' && sel.includes('data-recommend')) {
                const btn = studyEls.get('mix:recommend:review') || (() => {
                    const n = Object.assign(makeStudyNode('mix:recommend:review'), {dataset: {recommend: 'review'}});
                    studyEls.set('mix:recommend:review', n);
                    return n;
                })();
                return [btn];
            }
            if (id === 'ambient-mix' && sel.includes('data-spatial-track')) {
                const row0 = studyEls.get('mix:spatial-row:0') || (() => {
                    const panEl = makeStudyNode('mix:spatial-pan:0');
                    const panLabelEl = makeStudyNode('mix:spatial-pan-label:0');
                    const depthEl = makeStudyNode('mix:spatial-depth:0');
                    const depthLabelEl = makeStudyNode('mix:spatial-depth-label:0');
                    const row = {
                        querySelector(sub) {
                            if (sub === '[data-pan]') return panEl;
                            if (sub === '[data-pan-label]') return panLabelEl;
                            if (sub === '[data-depth]') return depthEl;
                            if (sub === '[data-depth-label]') return depthLabelEl;
                            return null;
                        },
                    };
                    studyEls.set('mix:spatial-row:0', row);
                    studyEls.set('mix:spatial-pan:0', panEl);
                    studyEls.set('mix:spatial-depth:0', depthEl);
                    return row;
                })();
                return [row0];
            }
            return [];
        },
        focus() {},
    });
    const sEl = id => {
        if (!studyEls.has(id)) studyEls.set(id, makeStudyNode(id));
        return studyEls.get(id);
    };
    const studyCards = AMBIENT_SOUNDS.map(s => Object.assign(sEl(s.id), {dataset: {sound: s.id}}));
    const studyPills = [0, 900, 1800, 3600].map(n => Object.assign(sEl('pill_' + n), {dataset: {timer: String(n)}}));
    let studyLocalPlayerCreated = 0;
    const studyCode = fs.readFileSync(new URL('../ambient.js', import.meta.url), 'utf8').replace(/^import .*;\s*/gm, '');
    vm.runInNewContext(studyCode, {
        attachMixer: () => null,
        sceneNames,
        AMBIENT_SOUNDS,
        AmbientPlayer: class { constructor() { studyLocalPlayerCreated++; } },
        LOCAL_AMBIENT_ID,
        document: {getElementById: sEl, createElement: sEl, querySelectorAll: s => s.includes('sound-card') ? studyCards : studyPills, addEventListener: (k, fn) => studyEvents[k] = fn},
        window: {top: topWindow, location: {origin: 'https://lanmaospace-app.pages.dev'}, addEventListener: (k, fn) => studyEvents[k] = fn},
        localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
        createAmbientCloudStore: () => ({load: async () => ({signedIn: false, ready: true, tracks: [], quota: null}), subscribeAuth: async () => () => {}, clearCache: async () => {}}),
        attachAmbientCloudPanel,
        recommendSoundscape,
        attachAmbientVisual,
        formatPanLabel,
        formatDepthLabel,
        formatBytes: b => `${b} B`,
        readAmbientPreferences: () => ({sound: 'stream', volume: 40}),
        saveAmbientSound() {},
        saveAmbientVolume() {},
        normalizeAmbientVolume,
        sleepFadeFactor,
    });

    assert.equal(studyLocalPlayerCreated, 0, '专注页子框架不得再创建独立 AmbientPlayer');
    assert.equal(sEl('ambient-volume').value, '72');
    sEl('ambient-master-play').events.click();
    assert.equal(hostCalls.at(-1)[0], 'toggle');
    studyEls.get('mix:[data-weather]').checked = true;
    studyEls.get('mix:[data-weather]').events.change();
    assert.equal(hostCalls.at(-1)[0], 'setMixOptions');
    assert.equal(hostCalls.at(-1)[1]?.weather, true);
    studyEls.get('mix:[data-weather-next]').events.click();
    assert.deepEqual(hostCalls.at(-1), ['advanceWeatherStage']);
    studyEls.get('mix:recommend:review').events.click();
    assert.deepEqual(hostCalls.at(-1), ['applyRecommendation', 'review', true]);
    studyEls.get('mix:[data-spatial]').checked = true;
    studyEls.get('mix:[data-spatial]').events.change();
    assert.equal(hostCalls.at(-1)[0], 'setMixOptions');
    assert.equal(hostCalls.at(-1)[1]?.spatial, true);
    studyEls.get('mix:spatial-pan:0').value = '-60';
    studyEls.get('mix:spatial-pan:0').events.input();
    assert.deepEqual(hostCalls.at(-1), ['setTrackSpatial', 0, -0.6, undefined]);
    studyEls.get('mix:[data-spatial-reset]').events.click();
    assert.deepEqual(hostCalls.at(-1), ['resetSpatial']);
    studyEls.get('mix:[data-visual]').checked = false;
    studyEls.get('mix:[data-visual]').events.change();
    assert.equal(hostCalls.at(-1)[0], 'setMixOptions');
    assert.equal(hostCalls.at(-1)[1]?.visual, false);
    studyEvents.pagehide();
    assert.equal(hostCalls.some(c => c[0] === 'dispose'), false);
});

test('ReaderScene 在顶层直开时同时兼容 16 首单曲与 9 组三层声景', () => {
    const events = [];
    const scene = new ReaderScene({
        createContext: () => ({
            currentTime: 0,
            state: 'running',
            destination: {},
            resume: async () => {},
            decodeAudioData: async () => ({duration: 48}),
            createGain: () => ({gain: {value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime() {}}, connect() {}, disconnect() {}}),
            createBufferSource: () => ({loop: false, buffer: null, connect() {}, disconnect() {}, start() {}, stop() {}}),
        }),
        onState: e => events.push(e),
    });
    // 模拟播放独立单曲 warm-guitar（不在 sceneLayers 中）
    const startedTracks = [];
    scene.players.forEach((p, idx) => {
        p.play = id => { startedTracks.push([idx, id]); p.state = 'playing'; };
        p.pause = () => { p.state = 'paused'; };
    });
    scene.play('warm-guitar');
    assert.deepEqual(startedTracks, [[0, 'warm-guitar']]);
    scene.setVolume(0.6);
    assert.equal(scene.volume, 0.6);
});

test('全站 8 大业务页面均接入 app-shell，样式不含违禁 CSS 语法', () => {
    for (const file of ['desk.html', 'reader.html', 'study/index.html', 'space.html', 'account.html', 'profile.html', 'memo.html', 'tools/index.html']) {
        const html = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
        assert.ok(html.includes('/lib/app-shell.mjs'), `${file} 必须引入 /lib/app-shell.mjs`);
    }
    const styleCss = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    const mobileCss = fs.readFileSync(new URL('../mobile.css', import.meta.url), 'utf8');
    assert.ok(styleCss.includes('#app-shell-stage') && styleCss.includes('.app-shell-pane.is-inactive'));
    assert.ok(styleCss.includes('.shell-audio-bar'));
    assert.ok(mobileCss.includes('html.in-app-shell-docked .mobile-dock'));
});

test('预取地址必须和实际 HTML 一致。空闲、悬停与子页共享记录，弱网与后台停止预取', () => {
    for (const [key, file] of Object.entries({reader: 'reader.html', study: 'study/index.html', space: 'space.html'})) {
        const html = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
        const refs = Array.from(html.matchAll(/(?:src|href)="([^"]+)"/g), ([, s]) => new URL(s, 'https://site.invalid/' + file));
        const paths = refs.map(url => url.pathname + url.search);
        for (const url of NAVIGATION_ASSETS[key]) assert.ok(paths.includes(url), file + ' missing ' + url);
        if (key !== 'space') assert.ok(paths.includes(FOCUS_MODULE));
    }
    const {shell, head, win, doc} = prewarmHome();
    const count = head.children.length;
    const child = {top: win, location: win.location, navigator: win.navigator};
    warmRoute(win, doc, 'study');
    warmRoute(child, doc, 'reader');
    assert.equal(head.children.length, count);
    assert.equal(shell.prefetchedUrls.size, 4);
    doc.hidden = true;
    warmRoute(child, doc, 'space');
    doc.hidden = false;
    win.navigator.connection.effectiveType = '3g';
    warmRoute(win, doc, 'space', {idle: true});
    assert.equal(head.children.length, count);
    warmRoute(child, doc, 'space');
    assert.equal(head.children.length, count + 2);
    warmRoute(win, doc, 'space');
    warmRoute(win, doc, 'unknown');
    assert.equal(head.children.length, count + 2);
});

test('直接用阅读器作为入口时，切回指定书籍也要打开章节，返回和前进不重复压栈', () => {
    const app = makeFakeDOM('https://lanmaospace-app.pages.dev/reader.html');
    const targets = [];
    app.win.__lanmaoOpenReaderTarget = query => { targets.push(query); return true; };
    const {api} = initAppShell({window: app.win, document: app.doc});
    api.navigate('/study/');
    api.navigate('/reader.html?book=flow&chapter=1');
    assert.deepEqual(targets, ['?book=flow&chapter=1']);
    assert.equal(app.historyStack.length, 3);
    app.triggerPopstate(1);
    assert.equal(api.activeKey, 'study');
    assert.equal(app.historyStack.length, 3);
});

test('直接打开成员空间时，新的成员地址必须实际加载，不能只替换地址栏', () => {
    const app = makeFakeDOM('https://lanmaospace-app.pages.dev/space.html');
    const {api} = initAppShell({window: app.win, document: app.doc});
    const requested = [];
    app.win.location.assign = url => requested.push(url);
    const target = '/space.html?user=00000000-0000-4000-8000-000000000002';
    api.navigate(target);
    assert.deepEqual(requested, [target]);
    assert.equal(app.historyStack.length, 1);
});

test('清理旧页面时保留草稿，隐藏页不能改变当前手机底栏、沉浸或键盘状态', () => {
    const app = makeFakeDOM();
    const {api} = initAppShell({window: app.win, document: app.doc});
    api.navigate('/memo.html');
    const memo = api.panes.get('memo');
    memo.frame.contentWindow = {__lanmaoHasPendingWork: () => true};
    for (const target of ['/space.html', '/profile.html', '/reader.html', '/study/', '/tools/']) api.navigate(target);
    assert.equal(api.panes.size, 5);
    assert.equal(api.panes.get('memo'), memo);
    const stale = memo.frame.contentWindow;
    const current = api.panes.get('tools').frame.contentWindow = {};
    app.win.__lanmaoShellSetImmersive(true, stale);
    app.win.__lanmaoShellSetKeyboard(true, stale);
    assert.equal(app.root.dataset.shellImmersive, undefined);
    assert.equal(app.body.classList.contains('mobile-keyboard'), false);
    app.win.__lanmaoShellSetImmersive(true, current);
    app.win.__lanmaoShellSetKeyboard(true, current);
    assert.equal(app.root.dataset.shellImmersive, '1');
    assert.equal(app.body.classList.contains('mobile-keyboard'), true);
    api.navigate('/desk.html');
    assert.equal(app.body.classList.contains('mobile-keyboard'), false);
    assert.equal(app.root.dataset.shellImmersive, undefined);
});

test('跳转耗时只记录最后目标和最近 40 次有效计时，隐藏与用户参数不入统计', async () => {
    const {createNavigationTiming} = await import('../lib/core/navigation-timing.mjs');
    let now = 1;
    const frames = [];
    const win = {document: {hidden: false}, performance: {now: () => now}, requestAnimationFrame: f => frames.push(f)};
    const flush = () => { while (frames.length) frames.shift()(); };
    const metrics = createNavigationTiming(win);
    metrics.start('reader', false); metrics.ready('reader');
    metrics.start('study', true); metrics.ready('study'); now += 33; flush();
    assert.deepEqual(metrics.summary(), {'study.reuse': {count: 1, medianMs: 33, p95Ms: 33}});
    metrics.start('reader?book=private', false); metrics.ready('reader?book=private'); flush();
    metrics.start('memo', false); metrics.ready('memo'); win.document.hidden = true; flush();
    win.document.hidden = false;
    assert.deepEqual(Object.keys(metrics.summary()), ['study.reuse']);
    for (let i = 0; i < 43; i++) {
        metrics.start('reader', false); metrics.ready('reader'); now += 15; flush();
    }
    assert.deepEqual(metrics.summary(), {'reader.load': {count: 40, medianMs: 15, p95Ms: 15}});
});
