// 发布验收专用，仅用于静态 GET 和只读的数据库结构检查。
import {setTimeout as delay} from 'node:timers/promises';

function retryable(status) {
    return status === 408 || status === 425 || status === 429 || status >= 500;
}

// 等待完整响应体。收到响应头后连接中断，仍按本次读取失败处理。
export async function readProbe(request, readBody, {
    timeouts = [12000, 24000, 40000],
    pause = delay,
    signal,
} = {}) {
    for (let i = 0; i < timeouts.length; i++) {
        signal?.throwIfAborted();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeouts[i]);
        const attempt = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        let retryAfter = 0;
        try {
            const response = await request(attempt);
            if (!retryable(response.status)) {
                return {response, value: await readBody(response), attempts: i + 1};
            }
            const header = response.headers?.get('retry-after');
            if (header) retryAfter = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
            response.body?.cancel().catch(() => {});
            throw new Error('HTTP ' + response.status);
        } catch (error) {
            if (signal?.aborted || i === timeouts.length - 1 || retryAfter > 5000) throw error;
        } finally {
            clearTimeout(timer);
        }
        await pause(Math.max(250 * (2 ** i), retryAfter || 0), undefined, {signal});
    }
    throw new Error('未配置请求超时');
}

// 最多同时取四份资源。保持与清单一致的输出顺序，便于跨次构建比较。
export async function mapLimited(items, limit, check) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('无效的并发数');
    const results = new Array(items.length);
    let index = 0;
    async function worker() {
        while (index < items.length) {
            const i = index++;
            results[i] = await check(items[i], i);
        }
    }
    await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
    return results;
}
