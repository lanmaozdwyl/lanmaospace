# 全站 11 页 33 组深浅色首屏与发版门禁

[`scripts/verify-space-release-gate.mjs`](../../scripts/verify-space-release-gate.mjs) 在本地回环服务和隔离浏览器中校验全站 11 个运行 HTML 页面 × 3 档视口/配色共 33 组首屏，并对静态资产清单、全站 `lib/ui/*.css` 版本号、`sw.js` 离线样式预缓存及 `lib/core/navigation-assets.mjs` 路由预取一致性执行审计。

## 运行方式

```sh
node scripts/verify-space-release-gate.mjs <站点根目录> <全新输出目录> [--strict-cache]
```

- **站点根目录**：支持源码工作树或构建产物 `dist/`，需包含全站 11 个 HTML 页面、`sw.js`、`lib/core/navigation-assets.mjs` 与 `config/version.json`。当目标目录（如 `dist/`）不包含 `config/assets.json` 时，自动回退读取仓库根目录的 `config/assets.json`，并严格在 `<站点根目录>` 内校验全部页面与静态文件存在性。
- **输出目录**：必须是仓库外且尚未存在的路径，运行后生成 33 张 PNG 截图与 `results.json`。
- **严格发版门禁 `--strict-cache`**：任一项满足即退出 1：
  1. 存在未附带 `?v=` 查询参数的 `lib/ui/*.css` 引用；
  2. 存在未接入 `lib/ui/` 样式体系的运行 HTML 页面；
  3. `offline.html` 引用的站内样式未完整纳入 `sw.js` 的 `ASSETS` 离线预缓存清单；
  4. `lib/core/navigation-assets.mjs` 的 `NAVIGATION_ASSETS` 与对应 HTML 页面实际引入版本不一致。

## 校验范围（33 组首屏 + 静态一致性）

1. **视觉与布局**：覆盖 `/`、`/reader.html`、`/study/`、`/login.html`（访客）、`/account.html`、`/profile.html`、`/space.html`、`/memo.html`、`/tools/`、`/404.html`（访客）、`/offline.html`（访客）在 `390×844` 浅色、`390×844` 深色与 `1440×900` 浅色下的 HTTP 200、字体就绪、零横向溢出、核心控件 ≥ 44×44 且中心命中、零脚本异常与意外跳转。
2. **专项回归保护**：`390×844` 书架首卡 `.card-progress-pill` 不被固定底栏遮挡；`/login.html` 不含指向 `index.html` 的访客回环链接。
3. **发布一致性单测**：配套单元测试位于 [`tests/release-gate.test.mjs`](../../tests/release-gate.test.mjs) 并已登记至 [`scripts/test-list.mjs`](../../scripts/test-list.mjs)。
