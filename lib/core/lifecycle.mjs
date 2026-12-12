// 同源保活框架与页面生命周期协作模块

export function sameOriginTopWindow(win = typeof window !== 'undefined' ? window : null) {
    try {
        if (!win) return null;
        const topWin = win.top || win;
        if (topWin !== win && topWin.location?.origin !== win.location?.origin) return null;
        return topWin;
    } catch {
        return null;
    }
}

export function isPaneActive(doc = typeof document !== 'undefined' ? document : null) {
    try {
        return doc?.documentElement?.dataset?.shellPaneActive !== '0';
    } catch {
        return true;
    }
}

export function dispatchPaneVisibility(targetWin, targetDoc, key, active, fallbackWin = null) {
    try {
        const targetRoot = targetDoc?.documentElement;
        if (targetRoot?.dataset) {
            targetRoot.dataset.shellPaneActive = active ? '1' : '0';
        }
    } catch {}
    try {
        const Ctor = targetWin?.CustomEvent || fallbackWin?.CustomEvent || globalThis.CustomEvent;
        if (targetWin && typeof Ctor === 'function') {
            targetWin.dispatchEvent?.(new Ctor('lanmao-pane-visibility', {detail: {active: Boolean(active), key}}));
        }
    } catch {}
}

export function onPaneVisibility(win, doc, handler) {
    if (!win || typeof win.addEventListener !== 'function' || typeof handler !== 'function') {
        return () => {};
    }
    const listener = event => {
        const active = event?.detail?.active !== undefined ? Boolean(event.detail.active) : isPaneActive(doc);
        handler(active, event?.detail || {});
    };
    win.addEventListener('lanmao-pane-visibility', listener);
    return () => {
        try { win.removeEventListener?.('lanmao-pane-visibility', listener); } catch {}
    };
}
