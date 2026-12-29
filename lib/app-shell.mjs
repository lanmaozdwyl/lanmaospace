// 同源保活视图外壳（Browser & PWA）：
// 1. 保持顶层页面不销毁（从而 AudioContext / 伴读声音 / 播放进度跨页不断流）
// 2. 用同源保活 <iframe> 承载其余视图（visibility: hidden + inert，不用 display: none，避免重排闪烁）
// 3. 当在 Android 客户端 LanmaoAndroidApp/ 原生多 WebView 壳内运行时自动让权，避免双壳嵌套。

import {dispatchPaneVisibility, sameOriginTopWindow} from './core/lifecycle.mjs';
import {FOCUS_MODULE, prefetchAllowed, prefetchedAssets, warmRoute} from './core/navigation-assets.mjs?v=20261229a';
import {createNavigationTiming} from './core/navigation-timing.mjs';

const ROUTE_TABLE = [
    {key: 'home', canonicalPath: '/desk.html', bare: 'desk'},
    {key: 'reader', canonicalPath: '/reader.html', bare: 'reader'},
    {key: 'study', canonicalPath: '/study/', bare: 'study'},
    {key: 'space', canonicalPath: '/space.html', bare: 'space'},
    {key: 'account', canonicalPath: '/account.html', bare: 'account'},
    {key: 'profile', canonicalPath: '/profile.html', bare: 'profile'},
    {key: 'memo', canonicalPath: '/memo.html', bare: 'memo'},
    {key: 'tools', canonicalPath: '/tools/', bare: 'tools'},
];

const BYPASS_BARE = new Set(['login', 'offline']);
const SPECIAL_PASS_PATHS = ['/lanmaospace.apk', '/sbproxy'];
const MAX_CACHED_FRAMES = 5;

const PANE_NAMES = {
    home: '书房', reader: '阅读器', study: '学习空间', space: '成员空间',
    account: '账号安全', profile: '头像设置', memo: '备忘录', tools: '工具站',
};

function scrollBehavior(win) {
    return win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
}

// 只在用户确实等了一会儿时提示。切走、成功或重试时，旧计时器不能覆盖当前页。
function createNavigationNotice(win, doc, stage, hostKey, retry, leave) {
    const box = doc.createElement('section');
    box.className = 'shell-notice';
    box.hidden = true;
    const card = doc.createElement('div');
    card.className = 'shell-notice-card';
    const mark = doc.createElement('span');
    mark.className = 'shell-notice-mark';
    mark.setAttribute('aria-hidden', 'true');
    const status = doc.createElement('p');
    status.setAttribute('role', 'status');
    const actions = doc.createElement('div');
    actions.className = 'shell-notice-actions';
    function action(label, onClick) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', onClick);
        actions.append(button);
        return button;
    }
    let current = null, delay, slow;
    const retryButton = action('重新加载', () => { if (current) retry(current); });
    action('返回' + PANE_NAMES[hostKey], leave);
    card.append(mark, status, actions);
    box.append(card);
    stage.append(box);

    function clear() {
        win.clearTimeout?.(delay);
        win.clearTimeout?.(slow);
        current?.frame.removeAttribute('aria-busy');
        current = null;
        box.hidden = true;
    }
    function show(pane, state) {
        if (current !== pane) return;
        const name = PANE_NAMES[pane.key];
        box.dataset.state = state;
        actions.hidden = state === 'waiting';
        status.textContent = state === 'error' ? name + '暂时无法打开，请检查网络后重试。'
            : state === 'slow' ? name + '加载较慢，可以继续等待或重新加载。'
            : '正在打开' + name + '…';
        box.hidden = false;
        if (state === 'error') {
            pane.frame.removeAttribute('aria-busy');
            if (doc.activeElement === pane.frame || doc.activeElement === doc.body) retryButton.focus?.({preventScroll:true});
        }
    }
    function watch(pane) {
        if (pane === current) return;
        clear();
        if (!pane || pane.ready || pane.mounted) return;
        current = pane;
        pane.frame.setAttribute('aria-busy', 'true');
        delay = win.setTimeout(() => show(pane, 'waiting'), 160);
        slow = win.setTimeout(() => show(pane, 'slow'), 8000);
    }
    function failed(pane) {
        clear();
        current = pane;
        show(pane, 'error');
    }
    return {clear, watch, failed};
}

function stripRouteBare(pathname) {
    let clean = String(pathname || '/').replace(/\/index\.html$/i, '').replace(/\.html$/i, '').replace(/\/+$/, '');
    clean = clean.replace(/^\/+/, '');
    if (clean === 'index') return '';
    return clean;
}

export function isNativeAppShell(nav = typeof navigator !== 'undefined' ? navigator : null) {
    return Boolean(nav && typeof nav.userAgent === 'string' && /LanmaoAndroidApp\//.test(nav.userAgent));
}

export function resolveShellRoute(href, baseHref) {
    if (href === null || href === undefined) return null;
    const raw = String(href).trim();
    if (!raw || raw.startsWith('#')) return null;
    if (/^(mailto:|tel:|javascript:|blob:|data:|about:)/i.test(raw)) return null;
    let url;
    try {
        url = new URL(raw, baseHref || 'https://lanmaospace-app.pages.dev/');
    } catch {
        return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (baseHref) {
        try {
            const baseUrl = new URL(baseHref);
            if (url.origin !== baseUrl.origin) return null;
        } catch {
            return null;
        }
    }
    if (SPECIAL_PASS_PATHS.some(prefix => url.pathname === prefix || url.pathname.startsWith(prefix + '/'))) {
        return null;
    }
    const bare = stripRouteBare(url.pathname);
    if (BYPASS_BARE.has(bare)) return null;
    const def = ROUTE_TABLE.find(item => item.bare === bare);
    if (!def) return null;
    const cleanParams = new URLSearchParams(url.search);
    cleanParams.delete('shell');
    const qs = cleanParams.toString();
    const publicSearch = qs ? `?${qs}` : '';
    const publicUrl = `${def.canonicalPath}${publicSearch}${url.hash || ''}`;
    return {
        key: def.key,
        canonicalPath: def.canonicalPath,
        pathname: url.pathname,
        search: publicSearch,
        hash: url.hash || '',
        publicUrl,
        rawUrl: url.href,
    };
}

export function buildShellFrameUrl(rawHref, baseHref) {
    const route = resolveShellRoute(rawHref, baseHref);
    if (!route) return '';
    const params = new URLSearchParams(route.search);
    params.set('shell', '1');
    const qs = params.toString();
    return `${route.canonicalPath}${qs ? `?${qs}` : ''}${route.hash}`;
}

export function shouldInterceptLink(link, event, currentLocation) {
    if (!link) return null;
    const rawAttr = link.getAttribute?.('href');
    if (rawAttr === null || rawAttr === undefined || rawAttr === '') return null;
    if (rawAttr.trim().startsWith('#')) return null;
    if (link.hasAttribute?.('download')) return null;
    const target = String(link.target || link.getAttribute?.('target') || '').trim().toLowerCase();
    if (target && target !== '_self') return null;
    if (event) {
        if (event.defaultPrevented) return null;
        if (typeof event.button === 'number' && event.button !== 0) return null;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
    }
    const baseHref = typeof currentLocation === 'string' ? currentLocation : currentLocation?.href;
    return resolveShellRoute(link.href || rawAttr, baseHref);
}

function sameOriginTop(win) {
    const topWin = sameOriginTopWindow(win);
    return topWin && topWin !== win ? topWin : null;
}

function setPaneInert(el, inactive) {
    if (!el) return;
    if (inactive) {
        el.setAttribute?.('inert', '');
        el.setAttribute?.('aria-hidden', 'true');
        if ('inert' in el) el.inert = true;
    } else {
        el.removeAttribute?.('inert');
        el.removeAttribute?.('aria-hidden');
        if ('inert' in el) el.inert = false;
    }
}

function createAudioBarDOM(doc) {
    const bar = doc.createElement('aside');
    bar.id = 'shell-audio-bar';
    bar.className = 'shell-audio-bar';
    bar.hidden = true;
    bar.setAttribute('aria-label', '常驻伴读控制条');

    const wave = doc.createElement('span');
    wave.className = 'shell-audio-wave';
    wave.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i++) wave.append(doc.createElement('span'));

    const info = doc.createElement('button');
    info.type = 'button';
    info.className = 'shell-audio-info';
    info.title = '打开伴读声音面板';
    const titleEl = doc.createElement('strong');
    titleEl.className = 'shell-audio-title';
    titleEl.textContent = '山间溪流';
    const subEl = doc.createElement('span');
    subEl.className = 'shell-audio-sub';
    subEl.textContent = '播放中';
    info.append(titleEl, subEl);

    const actions = doc.createElement('div');
    actions.className = 'shell-audio-actions';

    const playBtn = doc.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'shell-audio-btn shell-audio-play';
    playBtn.setAttribute('data-shell-audio-play', '');
    playBtn.setAttribute('aria-label', '暂停声音');
    playBtn.textContent = '⏸';

    const cycleBtn = doc.createElement('button');
    cycleBtn.type = 'button';
    cycleBtn.className = 'shell-audio-btn';
    cycleBtn.setAttribute('data-shell-audio-cycle', '');
    cycleBtn.setAttribute('aria-label', '切换下一组伴读声景');
    cycleBtn.title = '换一组声景';
    cycleBtn.textContent = '↻';

    const muteBtn = doc.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'shell-audio-btn';
    muteBtn.setAttribute('data-shell-audio-mute', '');
    muteBtn.setAttribute('aria-label', '静音声音');
    muteBtn.title = '静音 / 恢复音量';
    muteBtn.textContent = '🔉';

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'shell-audio-btn shell-audio-close';
    dismissBtn.setAttribute('data-shell-audio-dismiss', '');
    dismissBtn.setAttribute('aria-label', '收起迷你控制条');
    dismissBtn.title = '暂时收起';
    dismissBtn.textContent = '✕';

    actions.append(playBtn, cycleBtn, muteBtn, dismissBtn);
    bar.append(wave, info, actions);
    return {bar, wave, info, titleEl, subEl, playBtn, cycleBtn, muteBtn, dismissBtn};
}

function handleDocumentBack(doc) {
    if (!doc) return false;
    const openDialog = doc.querySelector?.('dialog[open]');
    if (openDialog && typeof openDialog.close === 'function') {
        openDialog.close();
        return true;
    }
    if (doc.body?.classList?.contains('focus-zen-active')) {
        const zenClose = doc.getElementById?.('focus-zen-close');
        if (zenClose) { zenClose.click(); return true; }
    }
    const pomoPanel = doc.getElementById?.('pomodoro-panel');
    if (pomoPanel && !pomoPanel.hidden) {
        doc.getElementById?.('pomodoro-close')?.click();
        return true;
    }
    const openDrawer = doc.querySelector?.('.reader-drawer:not([hidden])');
    if (openDrawer) {
        const backdrop = doc.getElementById?.('reader-backdrop');
        // 走阅读器自身的关闭逻辑，恢复触控与焦点；兼容尚未绑定事件的旧页面。
        backdrop?.click?.();
        if (!openDrawer.hidden) {
            openDrawer.hidden = true;
            if (backdrop) backdrop.hidden = true;
            doc.getElementById?.('reader-stage')?.classList?.remove('drawer-opened');
        }
        return true;
    }
    const viewReader = doc.getElementById?.('view-reader');
    if (viewReader && !viewReader.hidden) {
        const backBtn = doc.getElementById?.('btn-back-to-shelf') || doc.getElementById?.('btn-back-shelf');
        if (backBtn) { backBtn.click(); return true; }
    }
    return false;
}

function setupChildShell(win, doc, topWin) {
    const root = doc.documentElement;
    root?.classList?.add('in-app-shell');
    try {
        if (topWin.document?.querySelector?.('.mobile-dock')) {
            root?.classList?.add('in-app-shell-docked');
        }
    } catch {}

    function reportImmersive() {
        try {
            const readerView = doc.getElementById?.('view-reader');
            const isReading = Boolean(readerView && !readerView.hidden);
            const isZen = Boolean(doc.body?.classList?.contains('focus-zen-active'));
            topWin.__lanmaoShellSetImmersive?.(isReading || isZen, win);
        } catch {}
    }

    if (typeof win.MutationObserver === 'function' || typeof globalThis.MutationObserver === 'function') {
        const Observer = win.MutationObserver || globalThis.MutationObserver;
        try {
            const observer = new Observer(reportImmersive);
            const readerView = doc.getElementById?.('view-reader');
            if (readerView) observer.observe(readerView, {attributes: true, attributeFilter: ['hidden', 'class']});
            if (doc.body) observer.observe(doc.body, {attributes: true, attributeFilter: ['class']});
        } catch {}
    }
    reportImmersive();
    // 已有可交互内容时先撤掉等待提示，不等封面和其他非关键资源。
    topWin.__lanmaoShellMounted?.(win);

    // 同步子框架键盘态与导出的 blob 文件名，避免手机底栏挡住输入框或丢失导出文件名
    let fullHeight = win.visualViewport?.height || win.innerHeight || 0;
    function reportKeyboard() {
        try {
            const focused = doc.activeElement;
            const editing = Boolean(focused?.matches?.('textarea,input:not([type=checkbox]):not([type=radio]):not([type=file]),[contenteditable=true]'));
            const h = win.visualViewport?.height || win.innerHeight || fullHeight;
            if (!editing && h > 0) fullHeight = h;
            topWin.__lanmaoShellSetKeyboard?.(editing && fullHeight - h > 140, win);
        } catch {}
    }
    win.addEventListener?.('lanmao-pane-visibility', event => {
        if (event.detail?.active) { reportImmersive(); reportKeyboard(); }
    });
    win.visualViewport?.addEventListener?.('resize', reportKeyboard);
    doc.addEventListener?.('focusin', reportKeyboard);
    doc.addEventListener?.('focusout', () => setTimeout(reportKeyboard, 100));

    // 子框架跨路由点击直接交由顶层外壳保活切换
    doc.addEventListener?.('click', event => {
        const dl = event.target?.closest?.('a[download]');
        if (dl && typeof dl.href === 'string' && dl.href.startsWith('blob:') && dl.download) {
            try { topWin.LanmaoExport?.remember?.(dl.href, dl.download); } catch {}
        }
        const link = event.target?.closest?.('a[href]');
        // 学习页的节内跳转也由顶层统一写历史，保留修饰键打开新标签的行为。
        const studySection = link?.closest?.('.study-top nav') && link.getAttribute('href')?.startsWith('#');
        const route = shouldInterceptLink(link, event, win.location?.href || topWin.location?.href);
        if (studySection && !event.defaultPrevented && event.button === 0 && !event.metaKey &&
            !event.ctrlKey && !event.shiftKey && !event.altKey && doc.getElementById(link.hash.slice(1))) {
            event.preventDefault();
            topWin.__lanmaoShellNavigate?.(link.href);
            return;
        }
        if (!route) return;
        const currentRoute = resolveShellRoute(win.location?.href, win.location?.href);
        if (currentRoute && route.key === currentRoute.key && route.search === currentRoute.search && !route.hash) {
            event.preventDefault();
            win.scrollTo?.({top: 0, behavior: scrollBehavior(win)});
            return;
        }
        event.preventDefault();
        topWin.__lanmaoShellNavigate?.(route.publicUrl);
    });

    // Cmd/Ctrl+K 呼出顶层 Spotlight
    doc.addEventListener?.('keydown', event => {
        if ((event.metaKey || event.ctrlKey) && event.key?.toLowerCase?.() === 'k') {
            const trigger = topWin.document?.getElementById?.('spotlight-trigger');
            if (trigger) {
                event.preventDefault();
                trigger.click();
            }
        }
    });

    // 转发专注与伴读原生状态给顶层宿主（兼容 PWA/桌面联动）
    win.addEventListener?.('lanmao-native-focus', event => {
        try {
            const detail = event?.detail;
            (topWin.__lanmaoNativeState ??= {}).focus = detail;
            const Ctor = topWin.CustomEvent || win.CustomEvent || globalThis.CustomEvent;
            if (typeof Ctor === 'function') topWin.dispatchEvent?.(new Ctor('lanmao-native-focus', {detail}));
        } catch {}
    });
    win.addEventListener?.('lanmao-native-ambient', event => {
        try {
            const detail = event?.detail;
            (topWin.__lanmaoNativeState ??= {}).ambient = detail;
            const Ctor = topWin.CustomEvent || win.CustomEvent || globalThis.CustomEvent;
            if (typeof Ctor === 'function') topWin.dispatchEvent?.(new Ctor('lanmao-native-ambient', {detail}));
        } catch {}
    });
}

function setupHostShell(win, doc) {
    if (win.__lanmaoShellInitialized) return win.__lanmaoShellApi;
    win.__lanmaoShellInitialized = true;

    const hostRoute = resolveShellRoute(win.location?.href, win.location?.href) || {
        key: 'home',
        canonicalPath: '/desk.html',
        pathname: '/desk.html',
        search: '',
        hash: '',
        publicUrl: '/desk.html',
    };
    const root = doc.documentElement;
    if (root?.dataset) root.dataset.shellHost = hostRoute.key;

    let activeKey = hostRoute.key;
    let hostScrollY = 0;
    let audioBarDismissed = false;
    let ambientEverStarted = false;
    let currentHostSnap = null;
    let unsubscribeAmbient = null;
    let hostControls = [];

    const stage = doc.createElement('div');
    stage.id = 'app-shell-stage';
    stage.hidden = true;
    doc.body?.append?.(stage);

    const panes = new Map();
    const timing = createNavigationTiming(win);
    const notice = createNavigationNotice(win, doc, stage, hostRoute.key, retryPane, () => {
        activatePane(hostRoute, 'replace');
    });
    win.__lanmaoShellMounted = source => {
        for (const pane of panes.values()) {
            if (source !== pane.frame.contentWindow) continue;
            pane.mounted = true;
            if (pane.key === activeKey) notice.clear();
            break;
        }
    };
    doc.addEventListener?.('visibilitychange', () => { if (doc.hidden) timing.cancel(); });
    const prefetchedUrls = prefetchedAssets(win);
    // 从资料、备忘录等非计时页进入时，也让顶层持有唯一的调度器。
    // 不提前加载计时模块，直到子页确实需要它。
    win.__lanmaoEnsureFocusHost = async () => {
        if (!win.__lanmaoFocusHost) {
            if (!win.__lanmaoFocusReady) {
                win.__lanmaoBackgroundFocus = !['home', 'study', 'reader'].includes(hostRoute.key);
                await import(FOCUS_MODULE);
            }
            await win.__lanmaoFocusReady;
        }
        return win.__lanmaoFocusHost;
    };
    const audioUI = createAudioBarDOM(doc);
    doc.body?.append?.(audioUI.bar);

    function notifyHostVisibility(active) {
        if (root?.dataset?.shellPaneActive === (active ? '1' : '0')) return;
        dispatchPaneVisibility(win, doc, hostRoute.key, active, win);
    }

    function notifyPaneVisibility(pane, active) {
        if (!pane) return;
        let cw = null;
        let cd = null;
        try {
            cw = pane.frame.contentWindow;
            cd = pane.frame.contentDocument;
        } catch {}
        // 切换其他页面时，已隐藏的页面无需重复处理相同的可见状态。
        if (cd?.documentElement?.dataset?.shellPaneActive === (active ? '1' : '0')) return;
        dispatchPaneVisibility(cw, cd, pane.key, active, win);
    }

    notifyHostVisibility(true);

    function collectHostInertTargets() {
        const preserveIds = new Set(['app-shell-stage', 'shell-audio-bar', 'spotlight-dialog', 'mobile-menu']);
        const targets = [];
        for (const child of doc.body?.children || []) {
            if (!child || preserveIds.has(child.id)) continue;
            if (child.classList?.contains('mobile-dock') || child.classList?.contains('mobile-sheet')) continue;
            targets.push(child);
        }
        hostControls = targets;
        return targets;
    }

    function applyHostInert(inactive) {
        if (inactive === Boolean(hostControls.length)) return;
        const list = inactive ? collectHostInertTargets() : hostControls;
        for (const el of list) setPaneInert(el, inactive);
        if (!inactive) hostControls = [];
    }

    function syncThemeAcrossFrames() {
        const themeChoice = root?.dataset?.theme;
        for (const pane of panes.values()) {
            try {
                const fRoot = pane.frame.contentDocument?.documentElement;
                const fBody = pane.frame.contentDocument?.body;
                for (const el of [fRoot, fBody]) {
                    if (!el?.dataset) continue;
                    if (themeChoice) el.dataset.theme = themeChoice;
                    else delete el.dataset.theme;
                }
            } catch {}
        }
    }

    if (typeof win.MutationObserver === 'function' || typeof globalThis.MutationObserver === 'function') {
        const Observer = win.MutationObserver || globalThis.MutationObserver;
        try {
            const themeObs = new Observer(syncThemeAcrossFrames);
            if (root) themeObs.observe(root, {attributes: true, attributeFilter: ['data-theme']});
        } catch {}
    }

    function scrollChildHash(pane, hash, restorePosition = false) {
        try {
            const cw = pane.frame.contentWindow;
            const cd = pane.frame.contentDocument;
            if (cw && cw.location.hash !== hash) {
                // 只让外层地址写入一次历史，避免一次点击需要按两次返回。
                const url = new URL(cw.location.href || pane.lastUrl, win.location.href);
                const oldURL = url.href;
                if (hash && !cw.location.hash) pane.sectionStart = cw.scrollY || 0;
                url.hash = hash;
                cw.history?.replaceState(cw.history.state, '', url.href);
                const EventCtor = cw.HashChangeEvent || cw.Event;
                if (EventCtor) cw.dispatchEvent(new EventCtor('hashchange', {oldURL, newURL: url.href}));
                if (!hash && restorePosition) cw.scrollTo?.({top: pane.sectionStart || 0, behavior: 'auto'});
            }
            if (!hash) return;
            const target = cd?.getElementById?.(hash.slice(1));
            target?.scrollIntoView?.({behavior: scrollBehavior(win), block: 'start'});
        } catch {}
    }

    function syncTitleFromPane(pane) {
        if (!pane || pane.key !== activeKey) return;
        try {
            const title = pane.frame.contentDocument?.title;
            if (title) doc.title = title;
        } catch {}
    }

    function isAmbientOutOfViewOnHost() {
        if (activeKey !== hostRoute.key) return true;
        if (hostRoute.key === 'reader') return false;
        const ambientEl = doc.getElementById?.('ambient');
        if (!ambientEl || typeof ambientEl.getBoundingClientRect !== 'function') return true;
        const rect = ambientEl.getBoundingClientRect();
        const vh = win.innerHeight || 800;
        return rect.bottom < 80 || rect.top > vh - 40;
    }

    function refreshAudioBarVisibility() {
        const snap = currentHostSnap;
        const activeState = snap && (snap.state === 'playing' || snap.state === 'loading');
        const shouldShow = Boolean(
            snap &&
            !audioBarDismissed &&
            (activeState || (ambientEverStarted && activeKey !== hostRoute.key)) &&
            (activeKey !== hostRoute.key || isAmbientOutOfViewOnHost()) &&
            root?.dataset?.shellImmersive !== '1'
        );
        audioUI.bar.hidden = !shouldShow;
        doc.body?.classList?.toggle?.('shell-audio-visible', shouldShow);
    }

    function renderAudioBar(snap) {
        const previous = currentHostSnap;
        currentHostSnap = snap;
        if (!snap) {
            refreshAudioBarVisibility();
            return;
        }
        const active = snap.state === 'playing' || snap.state === 'loading';
        // 滚动、进度更新和切换页面不能撤销用户的收起操作。
        if (active) {
            ambientEverStarted = true;
            if (!previous || (previous.state !== 'playing' && previous.state !== 'loading') ||
                previous.id !== snap.id || previous.mix?.sceneId !== snap.mix?.sceneId) {
                audioBarDismissed = false;
            }
        }
        audioUI.titleEl.textContent = snap.title || '伴读声音';
        audioUI.subEl.textContent = snap.state === 'playing'
            ? '正在伴读'
            : snap.state === 'loading'
                ? '正在加载…'
                : '已暂停';
        audioUI.playBtn.textContent = active ? '⏸' : '▶';
        audioUI.playBtn.setAttribute('aria-label', active ? '暂停声音' : '继续声音');
        audioUI.playBtn.setAttribute('aria-pressed', String(active));
        audioUI.wave.classList.toggle('active', snap.state === 'playing');
        const vol = Number(snap.volume ?? 40);
        audioUI.muteBtn.textContent = vol === 0 ? '🔇' : vol < 50 ? '🔉' : '🔊';
        audioUI.muteBtn.setAttribute('aria-label', vol === 0 ? '恢复音量' : '静音声音');
        refreshAudioBarVisibility();
    }

    function bindHostAmbient(hostObj) {
        if (!hostObj || typeof hostObj.subscribe !== 'function') return;
        unsubscribeAmbient?.();
        unsubscribeAmbient = hostObj.subscribe(renderAudioBar);
    }

    if (win.__lanmaoAmbientHost) bindHostAmbient(win.__lanmaoAmbientHost);
    win.addEventListener?.('lanmao-ambient-host-ready', () => {
        if (win.__lanmaoAmbientHost) bindHostAmbient(win.__lanmaoAmbientHost);
    });
    win.addEventListener?.('scroll', refreshAudioBarVisibility, {passive: true});

    audioUI.playBtn.addEventListener('click', () => win.__lanmaoAmbientHost?.toggle?.());
    audioUI.cycleBtn.addEventListener('click', () => win.__lanmaoAmbientHost?.cycleScene?.());
    audioUI.muteBtn.addEventListener('click', () => win.__lanmaoAmbientHost?.toggleMute?.());
    audioUI.dismissBtn.addEventListener('click', () => {
        audioBarDismissed = true;
        refreshAudioBarVisibility();
    });
    audioUI.info.addEventListener('click', () => {
        if (activeKey === 'reader') {
            const readerPane = panes.get('reader');
            if (readerPane?.frame?.contentWindow?.__lanmaoOpenAudioPanel) {
                readerPane.frame.contentWindow.__lanmaoOpenAudioPanel();
                return;
            }
        }
        if (hostRoute.key === 'reader' && activeKey === 'reader' && win.__lanmaoOpenAudioPanel) {
            win.__lanmaoOpenAudioPanel();
            return;
        }
        if (activeKey === 'study' || activeKey === 'home') {
            if (activeKey === hostRoute.key) {
                doc.getElementById?.('ambient')?.scrollIntoView?.({behavior: scrollBehavior(win), block: 'start'});
            } else {
                const activePane = panes.get(activeKey);
                if (activePane) scrollChildHash(activePane, '#ambient');
            }
            return;
        }
        navigate('/study/#ambient');
    });

    function evictStalePaneIfNeeded(protectedKey) {
        if (panes.size < MAX_CACHED_FRAMES) return;
        // 移除 iframe 不保证触发 beforeunload。只回收确认可以丢弃的非活动页面。
        // 最多只有路由表中的页面数，草稿未保存时宁可暂时多留一页。
        let victim = null;
        for (const pane of panes.values()) {
            if (pane.key === protectedKey || pane.key === activeKey || pane.key === 'reader' || pane.key === 'study') continue;
            try {
                if (pane.frame.contentWindow?.__lanmaoHasPendingWork?.()) continue;
            } catch { continue; }
            if (!victim || pane.openedAt < victim.openedAt) victim = pane;
        }
        if (victim) {
            panes.delete(victim.key);
            victim.frame.remove?.();
        }
    }

    function retryPane(pane) {
        if (activeKey !== pane.key || panes.get(pane.key) !== pane || pane.ready || pane.mounted) return;
        const route = pane.pendingRoute || pane.route;
        panes.delete(pane.key);
        pane.frame.remove?.();
        activatePane(route, 'replace');
    }

    function failedPane(pane) {
        if (panes.get(pane.key) !== pane) return;
        pane.failed = true;
        pane.mounted = pane.ready = false;
        setPaneInert(pane.frame, true);
        if (activeKey !== pane.key) return;
        timing.cancel();
        doc.title = PANE_NAMES[pane.key] + '暂时无法打开 | 蓝昴空间';
        notice.failed(pane);
    }

    function applyPaneTarget(pane, route, restorePosition = false) {
        if (!pane.ready) {
            // 预热或子页替换期间只保留最后一次导航，不重复写入宿主历史。
            pane.pendingRoute = route;
            return;
        }
        const readerTarget = route.key === 'reader' && route.search;
        const opened = readerTarget && pane.frame.contentWindow?.__lanmaoOpenReaderTarget?.(route.search);
        if (!opened && (readerTarget || route.key === 'space') && pane.lastSearch !== route.search) {
            const frameUrl = buildShellFrameUrl(route.publicUrl, win.location?.href);
            pane.mounted = pane.ready = false;
            pane.route = route;
            pane.lastSearch = route.search;
            pane.lastUrl = frameUrl;
            pane.frame.contentWindow.location.replace(frameUrl);
            return;
        }
        if (route.hash || route.key === 'study' || route.key === 'home') {
            scrollChildHash(pane, route.hash, restorePosition);
        }
    }

    function createPane(route, frameUrl, prewarming = false) {
        evictStalePaneIfNeeded(route.key);
        const frame = doc.createElement('iframe');
        frame.className = 'app-shell-pane is-inactive';
        frame.title = PANE_NAMES[route.key];
        frame.dataset.shellPane = route.key;
        setPaneInert(frame, true);
        // 先设置 src 再插入文档，避免空白 history 帧干扰浏览器返回栈
        frame.src = frameUrl;
        const pane = {
            key: route.key,
            route,
            frame,
            lastUrl: frameUrl,
            lastSearch: route.search,
            pendingRoute: null,
            ready: false,
            mounted: false,
            failed: false,
            prewarming,
            openedAt: Date.now(),
        };
        frame.addEventListener('error', () => failedPane(pane));
        frame.addEventListener('load', () => {
            if (panes.get(pane.key) !== pane) return;
            // 断网错误页和 Service Worker 的离线兜底也会触发 iframe 的 load。
            try {
                const child = frame.contentDocument;
                const href = frame.contentWindow?.location?.href;
                if ((href && resolveShellRoute(href, win.location.href)?.key !== pane.key) ||
                    (child?.readyState && !child.documentElement.classList.contains('in-app-shell'))) {
                    failedPane(pane);
                    return;
                }
            } catch {
                failedPane(pane);
                return;
            }
            pane.failed = false;
            pane.ready = true;
            syncThemeAcrossFrames();
            notifyPaneVisibility(pane, pane.key === activeKey);
            const pending = pane.pendingRoute;
            pane.pendingRoute = null;
            if (pane.key !== activeKey) return;
            if (pending && pending.publicUrl !== pane.route.publicUrl) applyPaneTarget(pane, pending);
            if (pane.ready) {
                notice.clear();
                setPaneInert(frame, false);
                syncTitleFromPane(pane);
                timing.ready(pane.key);
            } else {
                notice.watch(pane);
            }
        });
        panes.set(route.key, pane);
        stage.append(frame);
        return pane;
    }

    function updateHistory(publicUrl, mode = 'push') {
        try {
            const cur = new URL(win.location.href);
            const target = new URL(publicUrl, cur.origin);
            const nextState = {shellKey: activeKey, shellUrl: target.pathname + target.search + target.hash};
            if (mode === 'push') {
                if (cur.pathname + cur.search + cur.hash !== nextState.shellUrl) {
                    win.history.pushState(nextState, '', nextState.shellUrl);
                }
            } else if (mode === 'replace') {
                win.history.replaceState(nextState, '', nextState.shellUrl);
            }
        } catch {}
    }

    function dispatchRouteChange(route) {
        try {
            const Ctor = win.CustomEvent || globalThis.CustomEvent;
            if (typeof Ctor === 'function') {
                win.dispatchEvent?.(new Ctor('lanmao-route-change', {detail: route}));
            }
        } catch {}
    }

    const hostOriginalTitle = doc.title;

    function activatePane(route, historyMode = 'push') {
        // 顶层个人空间只在启动时解析成员编号。切换目标成员时交给页面自身重新鉴权加载。
        if (hostRoute.key === 'space' && route.key === 'space' && route.search !== hostRoute.search) {
            if (historyMode === 'push') win.location.assign(route.publicUrl);
            else win.location.replace(route.publicUrl);
            return true;
        }
        const restorePosition = historyMode === 'none' && activeKey === route.key;
        const existing = panes.get(route.key);
        const needsReload = route.key === 'space' && existing?.lastSearch !== route.search;
        timing.start(route.key, route.key === hostRoute.key || Boolean(existing?.ready && !needsReload));
        if (route.key !== activeKey) doc.body?.classList?.remove('mobile-keyboard');
        const frameUrl = buildShellFrameUrl(route.publicUrl, win.location?.href);
        if (activeKey === hostRoute.key && route.key !== hostRoute.key) {
            hostScrollY = win.scrollY || 0;
        }
        activeKey = route.key;

        if (route.key === hostRoute.key) {
            notice.clear();
            stage.hidden = true;
            delete root.dataset.shellActive;
            delete root.dataset.shellImmersive;
            for (const pane of panes.values()) {
                pane.frame.classList.add('is-inactive');
                setPaneInert(pane.frame, true);
                notifyPaneVisibility(pane, false);
            }
            notifyHostVisibility(true);
            applyHostInert(false);
            if (hostOriginalTitle) doc.title = hostOriginalTitle;
            updateHistory(route.publicUrl, historyMode);
            if (route.key === 'reader' && route.search && (historyMode !== 'none' || win.history.state?.shellKey)) {
                const params = new URLSearchParams(route.search);
                if (params.has('book') || params.get('view') === 'read') {
                    const opened = win.__lanmaoOpenReaderTarget?.(route.search);
                    if (opened === false) {
                        win.location.replace(route.publicUrl);
                        return true;
                    }
                }
            }
            timing.ready(route.key);
            dispatchRouteChange(route);
            if (route.hash && route.hash !== '#home') {
                const target = doc.getElementById?.(route.hash.slice(1));
                if (target) target.scrollIntoView?.({behavior: scrollBehavior(win), block: 'start'});
            } else if (typeof win.scrollTo === 'function') {
                win.scrollTo({top: route.hash === '#home' ? 0 : hostScrollY, behavior: 'auto'});
            }
            refreshAudioBarVisibility();
            return true;
        }

        applyHostInert(true);
        notifyHostVisibility(false);
        stage.hidden = false;
        root.dataset.shellActive = route.key;
        delete root.dataset.shellImmersive;

        let pane = panes.get(route.key);
        if (pane?.failed) {
            panes.delete(route.key);
            pane.frame.remove?.();
            pane = null;
        }
        if (!pane) {
            pane = createPane(route, frameUrl, false);
        } else {
            pane.prewarming = false;
            pane.openedAt = Date.now();
            applyPaneTarget(pane, route, restorePosition);
            try {
                const cd = pane.frame.contentDocument;
                const isReading = Boolean(cd?.getElementById?.('view-reader') && !cd.getElementById('view-reader').hidden);
                const isZen = Boolean(cd?.body?.classList?.contains('focus-zen-active'));
                if (isReading || isZen) root.dataset.shellImmersive = '1';
            } catch {}
        }

        for (const entry of panes.values()) {
            const isTarget = entry.key === route.key;
            entry.frame.classList.toggle('is-inactive', !isTarget);
            setPaneInert(entry.frame, !isTarget);
            if (entry.ready) notifyPaneVisibility(entry, isTarget);
        }
        notice.watch(pane);
        updateHistory(route.publicUrl, historyMode);
        if (pane.ready) syncTitleFromPane(pane);
        else doc.title = PANE_NAMES[pane.key] + ' | 蓝昴空间';
        if (pane.ready) timing.ready(route.key);
        dispatchRouteChange(route);
        refreshAudioBarVisibility();
        return true;
    }

    function navigate(rawHref, {push = true} = {}) {
        const route = resolveShellRoute(rawHref, win.location?.href);
        if (!route) return false;
        return activatePane(route, push ? 'push' : 'none');
    }

    // 拦截顶层链接点击
    doc.addEventListener?.('click', event => {
        const link = event.target?.closest?.('a[href]');
        const route = shouldInterceptLink(link, event, win.location?.href);
        if (!route) return;
        if (route.key === activeKey && !route.hash && !route.search &&
            (route.key === hostRoute.key || link.closest?.('.mobile-dock'))) {
            const pane = panes.get(route.key);
            const current = resolveShellRoute(win.location.href, win.location.href);
            if (!pane?.failed && !current?.search) {
                // 同一入口只回到页首，保留计时、草稿与其他已打开的页面。
                event.preventDefault();
                if (pane && !pane.ready) return;
                if (pane && current?.hash) scrollChildHash(pane, '');
                if (current?.hash) {
                    updateHistory(route.publicUrl, 'replace');
                    dispatchRouteChange(route);
                }
                const view = pane ? pane.frame.contentWindow : win;
                const shelf = view?.document?.getElementById?.('view-bookshelf');
                const scroller = shelf && !shelf.hidden ? shelf : view;
                scroller?.scrollTo?.({top: 0, behavior: scrollBehavior(win)});
                return;
            }
        }
        if (route.key === activeKey && route.key === hostRoute.key && !route.search) {
            if (route.hash) {
                const el = doc.getElementById?.(route.hash.slice(1));
                if (el) {
                    event.preventDefault();
                    updateHistory(route.publicUrl, 'replace');
                    dispatchRouteChange(route);
                    el.scrollIntoView?.({behavior: scrollBehavior(win), block: 'start'});
                }
            }
            return;
        }
        event.preventDefault();
        navigate(route.publicUrl, {push: true});
    });

    win.addEventListener?.('popstate', () => {
        const route = resolveShellRoute(win.location?.href, win.location?.href);
        if (route) activatePane(route, 'none');
    });

    // 若浏览器前进/后退或退出登录切页需要子框架同步：监听全局退出状态
    win.addEventListener?.('storage', event => {
        if (event.key === 'lanmao_theme') syncThemeAcrossFrames();
    });

    // 暴露全站协作接口（含子框架调用与 Android 返回键/音量键桥接）
    win.__lanmaoShellNavigate = (href, opts) => navigate(href, opts);
    function currentFrame(source) {
        return !source || (activeKey !== hostRoute.key && source === panes.get(activeKey)?.frame.contentWindow);
    }
    win.__lanmaoShellSetImmersive = (active, source) => {
        if (activeKey === hostRoute.key || !currentFrame(source)) return;
        if (active) root.dataset.shellImmersive = '1';
        else delete root.dataset.shellImmersive;
        refreshAudioBarVisibility();
    };
    win.__lanmaoShellSetKeyboard = (open, source) => {
        if (!currentFrame(source)) return;
        doc.body?.classList?.toggle?.('mobile-keyboard', Boolean(open));
    };
    win.__lanmaoHandleBack = () => {
        if (handleDocumentBack(doc)) return true;
        if (activeKey !== hostRoute.key) {
            const pane = panes.get(activeKey);
            try {
                if (pane?.frame?.contentDocument && handleDocumentBack(pane.frame.contentDocument)) {
                    return true;
                }
            } catch {}
            navigate(hostRoute.publicUrl, {push: true});
            return true;
        }
        return false;
    };

    if (typeof win.__lanmaoVolumeKey === 'function') {
        const nativeVolumeKey = win.__lanmaoVolumeKey;
        win.__lanmaoVolumeKey = keyName => {
            if (activeKey !== hostRoute.key) {
                const pane = panes.get(activeKey);
                try {
                    if (pane?.frame?.contentWindow?.__lanmaoVolumeKey) {
                        return pane.frame.contentWindow.__lanmaoVolumeKey(keyName);
                    }
                } catch {}
            }
            return nativeVolumeKey(keyName);
        };
    } else {
        win.__lanmaoVolumeKey = keyName => {
            if (activeKey === hostRoute.key) return false;
            const pane = panes.get(activeKey);
            try {
                return pane?.frame?.contentWindow?.__lanmaoVolumeKey?.(keyName) || false;
            } catch {
                return false;
            }
        };
    }

    // 接收顶层通知栏指令并广播给已加载的子框架（例如专注闹钟暂停）
    win.addEventListener?.('lanmao-native-pause-focus', () => {
        for (const pane of panes.values()) {
            try {
                const cw = pane.frame.contentWindow;
                const Ctor = cw?.CustomEvent || win.CustomEvent || globalThis.CustomEvent;
                if (cw && typeof Ctor === 'function') cw.dispatchEvent(new Ctor('lanmao-native-pause-focus'));
            } catch {}
        }
    });
    win.addEventListener?.('lanmao-native-pause-ambient', () => {
        for (const pane of panes.values()) {
            try {
                const cw = pane.frame.contentWindow;
                const Ctor = cw?.CustomEvent || win.CustomEvent || globalThis.CustomEvent;
                if (cw && typeof Ctor === 'function') cw.dispatchEvent(new Ctor('lanmao-native-pause-ambient'));
            } catch {}
        }
    });

    // 首页二阶段空闲轻预载：只预下载阅读器与学习空间核心资源，绝不提前创建隐藏 iframe、执行脚本或读取本地库
    function scheduleIdlePrewarm() {
        if (hostRoute.key !== 'home' || !prefetchAllowed(win, doc, true)) return;
        const warm = () => {
            if (activeKey !== hostRoute.key || !win.__lanmaoShellInitialized) return;
            for (const key of ['reader', 'study']) warmRoute(win, doc, key, {idle: true});
        };
        if (typeof win.requestIdleCallback === 'function') {
            win.setTimeout?.(() => win.requestIdleCallback(warm, {timeout: 2500}), 900);
        } else {
            win.setTimeout?.(warm, 1400);
        }
    }
    scheduleIdlePrewarm();

    const api = {
        get activeKey() { return activeKey; },
        get hostKey() { return hostRoute.key; },
        panes,
        prefetchedUrls,
        getNavigationSummary: () => timing.summary(),
        audioBar: audioUI.bar,
        navigate,
        dispose() {
            timing.cancel();
            notice.clear();
            delete win.__lanmaoShellMounted;
            unsubscribeAmbient?.();
            for (const pane of panes.values()) pane.frame.remove?.();
            panes.clear();
            stage.remove?.();
            audioUI.bar.remove?.();
            delete win.__lanmaoEnsureFocusHost;
            delete win.__lanmaoShellInitialized;
        },
    };
    win.__lanmaoShellApi = api;
    return api;
}

export function initAppShell(env = {}) {
    const win = env.window || (typeof window !== 'undefined' ? window : null);
    const doc = env.document || (typeof document !== 'undefined' ? document : null);
    if (!win || !doc) return null;
    if (isNativeAppShell(win.navigator)) {
        // 原生端管理标签页，弹层关闭、触控恢复和返回书架仍由页面统一处理。
        win.__lanmaoHandleBack = () => handleDocumentBack(doc);
        return null;
    }

    const currentRoute = resolveShellRoute(win.location?.href, win.location?.href);
    if (!currentRoute) return null;

    const topWin = sameOriginTop(win);
    if (topWin) {
        setupChildShell(win, doc, topWin);
        return {mode: 'child', route: currentRoute};
    }
    return {mode: 'host', route: currentRoute, api: setupHostShell(win, doc)};
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__lanmaoDisableAutoShell) {
    initAppShell();
}
