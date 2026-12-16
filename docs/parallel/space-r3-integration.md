# 蓝昴空间网站第三轮集成记录

范围为本地候选。固定起点 `458d2760d3913b0c7c05e96bbe5a16c07ceaed99`（第二轮本地集成候选）。下表按第一父链顺序列出可单独导出的恢复点。

| 窗口 | 交付 | 双亲合并 | 独立归档复验 |
| --- | --- | --- | --- |
| A | `502534529dd41e7e3384353f22bd9527ff1c0630` | `b8c57c01700a03890d60b6b73408afd25d370b46` | 30 项专项、三档首屏、390/360 邮箱脱敏切换与 Tab 焦点可见 |
| B | `4735d977b9e1f92d88e964803cb6a3e0d5c7f5d0` | `792747b0ea57ea24bc94fbb6521e9f66e12c8ef9` | 29 项专项、三档首屏、预设与配色切换、未保存修改微徽章与 Tab 焦点 |
| C | `e024833884faba74ac58521ba497e595977fbc7a` | `7aa5adfa205f0d3b92415631de46598cd91bf722` | 61 项专项（含 Chrome 成员浏览器测试）、三档首屏、成员搜索与 Tab 焦点 |
| D | `dcfbd79dbe7b33a5ef76b1ae4a4f1a66a86f5a0b` | `ed641c1b5a9dbedab6ca94e66a942411635e17ac` | 21 组深浅色首屏正例及复用目录、缺页站点、`--strict-cache` 三个负例 |

## 接线和影响

- 三个登录后子页均在已有样式之后按顺序接入 `lib/ui/tokens.css`、`lib/ui/components.css` 与各自局部样式：
  - 账号安全页 `account.html`：新增 `lib/ui/account-start.css`（限定 `html[lang][lang] body.account-page`），将导航、卡片、脱敏按钮（≥44×44）、改密主按钮与高对比度危险描边退出按钮统一映射至 `--lm-*` 变量。
  - 头像设置页 `profile.html`：补充 `<body class="profile-page">`，新增 `lib/ui/profile-start.css`（限定 `html[lang][lang] body.profile-page`），统一标题强调色、卡片、预设与配色按钮双环高亮、文件上传区、保存/重置按钮与键盘焦点环。
  - 成员空间页 `space.html`：新增 `lib/ui/space-start.css`（限定 `html[lang][lang] body.space-page`），统一导航、个人名片、主页/动态表单、Markdown 工具栏、成员网格与分页控件的明暗对比与触控布局。
- 门禁与长期回归：
  - 窗口 D 新增 `scripts/verify-space-r3-gate.mjs` 与 [门禁说明](../ui/r3-visual-gate.md)，在本地回环与隔离浏览器中校验 7 个核心页面 × 3 档视口/配色共 21 组首屏，同时核对 `config/assets.json` 白名单覆盖与 `lib/ui/*.css` 的 `?v=` 缓存参数情况。
  - 提交 `0ac27121fd0c79fec2c239566427f1900033fb59` 在 `scripts/verify-browser.mjs` 新增 `/lib/ui/{account,profile,space}-start.css` HTTP 校验以及 `account.html` 脱敏切换、`profile.html` 预设与脏徽章的深色回归场景。
  - 首轮全量干净归档复验中发现 `dist/` 仅拷贝 `config/version.json` 而故意不打包 `config/assets.json`，导致门禁脚本校验 `dist` 时报缺清单；提交 `7edf28b9dc1a08795acc57c38d242fb9a8c68c86` 修复 `scripts/verify-space-r3-gate.mjs` 在目标目录无清单时回退读取仓库 `config/assets.json`，并同步更新 [门禁说明](../ui/r3-visual-gate.md)，未改动任何线上运行文件。
- 新增样式全部位于 `lib/ui/`，已纳入 `config/assets.json` 的运行清单，未修改服务端逻辑、权限策略、版本号或主分支。

## 本地复验

在全新归档根目录运行。先准备 [README 所列工具](../../README.md) 与外置 PGlite。以下命令使用全新临时输出目录：

```sh
set -e
evidence=$(mktemp -d)
node scripts/build.mjs
node scripts/verify-space-visual.mjs dist "$evidence/screens"
node scripts/verify-space-r3-gate.mjs dist "$evidence/gate"
node scripts/verify-browser.mjs dist
node tests/permissions.test.mjs
node scripts/sync-android-web.mjs --out "$evidence/android-web"
node scripts/verify-android-sync.mjs --out "$evidence/android-web"
```

## 发布前复核与回退

1. 当前 7 个页面（`index.html`、`reader.html`、`study/index.html`、`login.html`、`account.html`、`profile.html`、`space.html`）共 21 处 `lib/ui/*.css` 引用均未附带 `?v=` 查询参数；发版上线前须统一对齐 `config/version.json`、`?v=` 缓存参数、`_headers`、`sw.js`、`lib/core/navigation-assets.mjs` 预取列表，并可用 `node scripts/verify-space-r3-gate.mjs dist "$evidence/gate" --strict-cache` 检验归零。
2. 先用隔离账号在 Android/iOS 真机复核软键盘、文件选择、WebView 返回与安全区；远端工作流、正式站、`verify-live`、真实邮件与 APK 构建发布均未在本轮执行。
3. 如需分窗回退，可在独立恢复分支对对应合并提交执行 `git revert -m 1 <合并SHA>`，若撤回 A/B 需同步调整 `0ac2712` 在 `scripts/verify-browser.mjs` 中的对应场景；全量回退至第二轮候选可直接基于 `458d2760d3913b0c7c05e96bbe5a16c07ceaed99` 另建恢复分支。
