# 第三轮全站深浅色首屏与缓存门禁

[`scripts/verify-space-r3-gate.mjs`](../../scripts/verify-space-r3-gate.mjs) 在本地回环服务和隔离浏览器中校验 7 个核心页面在 3 档视口/配色下的 21 组首屏，同时执行 `lib/ui/*.css` 白名单与 `?v=` 缓存参数审计。

## 运行方式

```sh
node scripts/verify-space-r3-gate.mjs <站点根目录> <全新输出目录> [--strict-cache]
```

- **站点根目录**：支持源码工作树或构建后的 `dist/`，需包含 `index.html`、`reader.html`、`study/index.html`、`login.html`、`account.html`、`profile.html`、`space.html` 与 `config/version.json`；当目标目录（如构建产物 `dist/`）未包含 `config/assets.json` 时，回退读取仓库根目录的 `config/assets.json`，并严格在 `<站点根目录>` 内校验页面与 `lib/ui/*.css` 文件存在性。
- **输出目录**：必须是仓库外且尚未存在的路径（防止覆盖历史证据），运行后生成 21 张 PNG 截图与 `results.json`。
- **可选 `--strict-cache`**：开启严格发版前缓存门禁。当任一上线 HTML 引用了未带 `?v=` 版本参数的 `lib/ui/*.css` 时返回非零退出码；日常本地迭代不传该参数时仅在 `results.json` 的 `cacheAudit` 中列出清单供总控核对。

## 校验范围（21 组首屏 + 静态清单）

1. **视觉与布局**：`/`、`/reader.html`、`/study/`、`/login.html`（访客）、`/account.html`、`/profile.html`、`/space.html` 各测 `390×844` 浅色、`390×844` 深色与 `1440×900` 浅色，要求 HTTP 200、无 `pageerror`、无意外导航、字体就绪、文档零横向溢出、主控件触屏 ≥ 44×44 CSS 像素且中心命中。
2. **专项回归保护**：`390×844` 书架校验首卡 `.card-progress-pill` 位于固定工具栏上方且命中卡片；访客 `/login.html` 校验不含指向 `index.html` 的回环链接。
3. **白名单与缓存审计**：所有 HTML 引用的 `lib/ui/*.css` 必须真实存在且被 `config/assets.json` 覆盖，并统计缺 `?v=` 版本参数的数量与清单。
