// 只在当前页内计数。记录从切换开始到目标框架载入后的下一次绘制机会。
// 不保留地址、查询参数、书名、账号或具体行为时间，不持久化、不发送。
const pages = new Set(['home', 'reader', 'study', 'space', 'account', 'profile', 'memo', 'tools']);

export function createNavigationTiming(win) {
    const recent = [];
    let pending = null;
    const clock = () => win.performance?.now?.() ?? Date.now();
    return {
        start(page, reused) {
            pending = pages.has(page) && !win.document?.hidden
                ? {page, reused, start: clock(), scheduled: false} : null;
        },
        ready(page) {
            const request = pending;
            if (!request || request.page !== page || request.scheduled) return;
            request.scheduled = true;
            const finish = () => {
                if (pending !== request) return;
                pending = null;
                if (win.document?.hidden) return;
                const elapsed = Math.round(clock() - request.start);
                if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 60000) return;
                if (recent.length >= 40) recent.shift();
                recent.push({page, reused: request.reused, ms: elapsed});
            };
            if (win.requestAnimationFrame) win.requestAnimationFrame(() => win.requestAnimationFrame(finish));
            else finish();
        },
        cancel() { pending = null; },
        summary() {
            const buckets = new Map();
            for (const {page, reused, ms} of recent) {
                const key = page + (reused ? '.reuse' : '.load');
                if (!buckets.has(key)) buckets.set(key, []);
                buckets.get(key).push(ms);
            }
            return Object.fromEntries([...buckets].map(([key, times]) => {
                times.sort((a, b) => a - b);
                return [key, {count: times.length, medianMs: times[Math.floor((times.length - 1) / 2)],
                    p95Ms: times[Math.ceil(times.length * 0.95) - 1]}];
            }));
        },
    };
}
