// PDF.js 在页面和独立 Worker 中分别运行。只补齐当前环境缺失的接口。
if (typeof Promise.withResolvers !== 'function') {
    Object.defineProperty(Promise, 'withResolvers', {
        configurable: true, writable: true,
        value: function withResolvers() {
            let resolve, reject;
            const promise = new this((ok, fail) => { resolve = ok; reject = fail; });
            return {promise, resolve, reject};
        },
    });
}

// 字体解析会对数组、交叉引用表和二进制数据使用负下标。
for (const prototype of [Array.prototype, Object.getPrototypeOf(Uint8Array.prototype)]) {
    if (typeof prototype.at === 'function') continue;
    Object.defineProperty(prototype, 'at', {
        configurable: true, writable: true,
        value: function at(index) {
            const length = this.length;
            const offset = Math.trunc(+index) || 0;
            const position = offset < 0 ? length + offset : offset;
            return position >= 0 && position < length ? this[position] : undefined;
        },
    });
}
