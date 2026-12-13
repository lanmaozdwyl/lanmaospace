// 统一番茄钟顶层宿主发现、注册与桥接工具
import {sameOriginTopWindow} from './lifecycle.mjs';

export function getTopFocusHost(win = typeof window !== 'undefined' ? window : null) {
    const topWin = sameOriginTopWindow(win);
    if (!topWin || topWin === win) return null;
    try {
        return topWin.__lanmaoFocusHost || null;
    } catch {
        return null;
    }
}

export function attachTopFocusHost(win, onAttach) {
    const topWin = sameOriginTopWindow(win);
    if (!topWin || topWin === win || typeof onAttach !== 'function') return false;
    try {
        if (topWin.__lanmaoFocusHost) {
            return Boolean(onAttach(topWin.__lanmaoFocusHost));
        }
        topWin.addEventListener?.('lanmao-focus-host-ready', () => {
            if (topWin.__lanmaoFocusHost) onAttach(topWin.__lanmaoFocusHost);
        }, {once: true});
    } catch {}
    return false;
}

export function registerFocusHost(win, api) {
    if (!win || !api) return api;
    try {
        win.__lanmaoFocusHost = api;
        const Ctor = win.CustomEvent || globalThis.CustomEvent;
        if (typeof Ctor === 'function') {
            win.dispatchEvent?.(new Ctor('lanmao-focus-host-ready'));
        }
    } catch {}
    return api;
}

// Within one app shell the host may have a newer clock than Web Storage.
export function pendingFocus(key, win = typeof window !== 'undefined' ? window : null) {
    const host = sameOriginTopWindow(win)?.__lanmaoFocusHost;
    const snapshot = host?.getSnapshot?.();
    return snapshot?.unsaved && !snapshot.ended && snapshot.key === key ? snapshot.state : null;
}
