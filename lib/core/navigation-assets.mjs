import {sameOriginTopWindow} from './lifecycle.mjs';

// 与页面中实际引用的版本 URL 保持一致，测试会检查预取、预加载和最终引用。
// 不预取含用户参数的地址，也不预取需要重新验证的 HTML。
export const NAVIGATION_ASSETS = Object.freeze({
    reader: ['/reader.css?v=20261213a', '/reader.js?v=20261213a'],
    study: ['/study/study.css?v=20261207a', '/study/study.js?v=20261212c'],
    space: ['/space.css', '/space.js'],
});
export const FOCUS_MODULE = '/focus.js?v=20261212c';

export function prefetchAllowed(win, doc, idle = false) {
    const connection = win.navigator?.connection;
    return !doc.hidden && !connection?.saveData && !/2g/.test(connection?.effectiveType || '') &&
        !(idle && connection?.effectiveType === '3g') && win.navigator?.onLine !== false &&
        !/LanmaoAndroidApp\//.test(win.navigator?.userAgent || '');
}

export function prefetchedAssets(win) {
    const top = sameOriginTopWindow(win) || win;
    return top.__lanmaoPrefetchedAssets ??= new Set();
}

export function warmRoute(win, doc, route, {idle = false} = {}) {
    if (!Object.hasOwn(NAVIGATION_ASSETS, route) || !prefetchAllowed(win, doc, idle)) return;
    const top = sameOriginTopWindow(win) || win;
    const shell = top.__lanmaoShellApi;
    if (route === shell?.hostKey || shell?.panes?.has(route)) return;
    const head = top.document?.head || doc.head || doc.querySelector?.('head');
    const owner = top.document || doc;
    if (!head || typeof owner.createElement !== 'function') return;
    const seen = prefetchedAssets(win);
    for (const href of NAVIGATION_ASSETS[route]) {
        if (seen.has(href)) continue;
        const hint = owner.createElement('link');
        hint.rel = 'prefetch';
        hint.href = href;
        hint.setAttribute?.('rel', 'prefetch');
        hint.setAttribute?.('href', href);
        head.append?.(hint);
        seen.add(href);
    }
}
