# 蓝昴空间网站第四轮集成记录

范围为本地候选。固定起点 `8c1a700c7c47ac744fa5c10cba283e1f22dbb7a7`（第三轮本地集成候选）。下表按第一父链顺序列出可单独导出的恢复点。

| 窗口 | 交付 | 双亲合并 | 独立归档复验 |
| --- | --- | --- | --- |
| A | `5162d33f84aaddc8ebdb20fa0a40a6e347b3d0bf` | `fae7fe3203a2b72f29962c413717341a03335d3b` | 73 项专项、三档首屏、解锁 Tab 焦点与非店主面板尺寸无横溢 |
| B | `5dd0287199809e417d546665ced65dd5cd4eba5b` | `cf3e1eb485a520b0475d6caaed9999476cad6d33` | 39 项专项、三档首屏、分类切换/搜索清空/空态重置与快捷键交互 |
| C | `0e459c5d34df744ca1631c807fc747c83104a753` | `c256fca632e12e7e52921902f6cf7677321ef322` | 36 项专项、404 与离线两页各三档首屏、Tab 焦点与暗色 CTA 对比修复 |
| D | `b41f960892baf53a68acb2e2957b5521a11319e8` | `a67588eeae13f0fa0cca8e77e4f46b42cee3795c` | 18 项单测、33 组全站门禁正例及 `--strict-cache`/复用/缺页三项负例 |

## 接线和影响

- 全站最后 4 个未接入 `--lm-*` 规范的运行 HTML 页面已收官完成，现全站 11 个运行页面均已纳入统一设计令牌与局部作用域样式：
  - 私人备忘录页 `memo.html`：补充 `<body class="memo-page">` 与 `lib/ui/memo-start.css`（限定 `html[lang][lang] body.memo-page`），统一卡片、口令与编辑器表单、次确认危险按钮、标签云胶囊与键盘焦点环。
  - 蓝昴工具箱页 `tools/index.html`：新增 `lib/ui/tools-start.css`（限定 `html[lang][lang] body.tools-page`），统一吸顶顶栏、搜索框与清空钮、分类筛选胶囊与数字徽章、工具卡片及空状态重置按钮对比度。
  - 404 与离线兜底页 `404.html`、`offline.html`：清理内联 `<style>` 与内联 `style=` 属性，补充 `viewport-fit=cover`，新增 `lib/ui/fallback-start.css`（限定 `html[lang][lang] body.fallback-page`），修复基线暗色按钮低对比问题。
- 发版缓存参数、Service Worker 与长期门禁：
  - 提交 `2dd70c5773c1acdc1584e5e9b769fefb765b9225` 将全站 11 个运行 HTML 页面共 33 处 `lib/ui/*.css` 引用统一附带 `?v=20261215a`，同步升级 `sw.js` 至 `lanmaospace-shell-v3`（补齐 `offline.html` 所需 `/lib/ui/{tokens,components,fallback-start}.css?v=20261215a` 离线预缓存，按 `pathname + search` 精确匹配），并将 `config/version.json` 的 `webVersion` 升至 `2026-12-15.1`。
  - 窗口 D 新增 `scripts/verify-space-release-gate.mjs`、[全站门禁说明](../ui/release-visual-gate.md) 与单元测试 `tests/release-gate.test.mjs`（纳入 `scripts/test-list.mjs` 默认构建清单），覆盖全站 11 页 × 3 档视口/配色共 33 组首屏，并对 `?v=` 参数、`lib/ui/` 页面全覆盖、`sw.js` 离线样式一致与 `lib/core/navigation-assets.mjs` 路由预取一致性执行 `--strict-cache` 强制门禁。
  - 提交 `0b3221daf383a5a2a9734ee94a88263067d602fd` 在 `scripts/verify-browser.mjs` 新增 `/tools/`、`/404.html`、`/offline.html` 与三份新 CSS HTTP 校验及深色回归场景。

## 本地复验

在全新归档根目录运行。先准备 [README 所列工具](../../README.md) 与外置 PGlite。以下命令使用全新临时输出目录：

```sh
set -e
evidence=$(mktemp -d)
node scripts/build.mjs
node scripts/verify-space-visual.mjs dist "$evidence/screens"
node scripts/verify-space-r3-gate.mjs dist "$evidence/r3-gate" --strict-cache
node scripts/verify-space-release-gate.mjs dist "$evidence/release-gate" --strict-cache
node scripts/verify-browser.mjs dist
node tests/permissions.test.mjs
node scripts/sync-android-web.mjs --out "$evidence/android-web"
node scripts/verify-android-sync.mjs --out "$evidence/android-web"
```

## 发布前复核与回退

1. 当前全站 11 个 HTML 页面的 33 处 `lib/ui/*.css` 引用、`sw.js` 离线预缓存与 `config/version.json`（`webVersion: "2026-12-15.1"`）已对齐，`verify-space-r3-gate.mjs` 与 `verify-space-release-gate.mjs` 的 `--strict-cache` 均已归零通过；若后续单独升级任一 CSS，须同步递增 `?v=` 参数、对应 `sw.js` 条目（若影响 `offline.html`）与 `webVersion`。
2. 上线前仍需用隔离账号在 Android/iOS 真机核实软键盘、文件选择、离线弱网恢复与安全区；远端工作流、正式站、`verify-live`、真库 `verify-db`、真实邮件与 APK 构建发布均未在本轮执行。
3. 如需分窗回退，可在独立恢复分支对对应合并提交执行 `git revert -m 1 <合并SHA>`（若单独撤回 C 需同步调整 `2dd70c5` 在 `sw.js` 的离线样式条目；撤回 A/B/C 需同步调整 `0b3221d` 在 `scripts/verify-browser.mjs` 中的对应场景）；全量回退至第三轮候选可直接基于 `8c1a700c7c47ac744fa5c10cba283e1f22dbb7a7` 另建恢复分支。
