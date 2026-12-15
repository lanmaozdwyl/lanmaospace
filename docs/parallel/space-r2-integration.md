# 蓝昴空间网站第二轮集成记录

范围为本地候选。固定起点 `020288098288539f667bc18b95c90bee05909b5f`（第一轮本地集成候选）。下表按第一父链顺序列出可单独导出的恢复点。

| 窗口 | 交付 | 双亲合并 | 独立归档复验 |
| --- | --- | --- | --- |
| B | `e5c855f365e6a57b1d8e5fca5835501f9a313267` | `a8cd3bc5734d6c30e2c1dfacfaed7b58708fa146` | 107 项测试、三档首屏、390×844 首排未读与返回已读进度命中卡片、360×665 四纸与导入 |
| A | `5e995b851f8d4012faec52bb0e6c085129631ea7` | `98287f14b81683ec2ebf41d376c585060db0c74a` | 40 项测试、三档首屏、试读弹窗、专注收起跨页连续、待复习入口 |
| C | `97e9bd5db7bc830bb8c0e3a4ec8a978c222ac39f` | `c044d9f8550557ba757c7a1df28a67df0f391587` | 50 项测试、三档首屏、9 组视口对比与焦点、320/360 五键在底栏上方、跨页计时与声音连续 |
| D | `d5921cc3887725c44c91c77628e814e67fcfabc4` | `3f2f74e1cd676b9a819232f992fee5ac35a181c8` | 三档首屏、访客去回环、面板切换、Tab 顺序、360×409 长提示滚动与保护页 `next`；旧回环断言见下 |

## 接线和影响

- 四个页面均在旧样式之后按顺序引入 `lib/ui/tokens.css`、`lib/ui/components.css` 与各自局部样式：
  - 首页 `index.html`：新增 `lib/ui/home-start.css`（限定 `body.home-simple #home`），优化宋体标题层级、主次入口比例、键盘焦点衬底与深色湖景淡边。
  - 书架 `reader.html`：新增 `lib/ui/shelf-start.css`（限定 `body.reader-body #view-bookshelf`），收紧手机推荐与工具间距使 390×844 首排进度完全位于固定底栏上方，增加 44px 按压稳定与键盘避让。
  - 学习空间 `study/index.html`：新增 `lib/ui/study-focus.css`（限定 `body.study-page #focus`），接入主题色变量、表盘湖景衬底、模式选中与五项操作 320px/360px 底栏避让及横屏禅定滚动。
  - 登录页 `login.html`：新增 `lib/ui/login-start.css`（限定 `body.login-page #login-intro / #login-panel / #register-panel`），将顶栏两个触发访客循环重定向的 `index.html` 链接合并为非交互品牌标识，表单控件接入 `.lm-card`、`.lm-field`、`.lm-btn`。
- `5662205ce6717e86402c993cd63a7093edde171c` 协调了窗口 D 与旧测试的冲突，并扩充长期浏览器回归；`656c3eba67e2457d15bf345c04b431d238977536` 修正了首页三状态回归用例在同上下文中试读写入进度后的校验顺序：
  - `tests/login-security.test.mjs`：经基线实测复现访客在 `/login.html` 点击「返回首页」会跳转 `/index.html` 并被守卫立即回跳 `/login.html?next=%2Findex.html`，确认原链接属于死循环。保留 44px 触控与 `viewport-fit=cover` / `safe-area-inset-top` 断言，将顶栏检查更新为非交互品牌标识、无 `index.html` 回环并保留注册/登录/找回切换按钮。
  - `tests/mobile.test.mjs`：保留 `mobile.css` 中 `:not(.memo-topbar-back)` 对其余子页返回链接的保护规则，更新提示文案。
  - `scripts/verify-browser.mjs`：补充 4 个新局部样式的 HTTP 200 标记检查，并新增 4 项长期回归（书架 390×844 首排进度不遮挡及返回再查、首页试读/收起专注/待复习三状态、访客登录无回环与 360×409 短屏滚动、学习页 320×568 窄屏五键与单时钟启停）。
- 新增样式全部位于 `lib/ui/`，已覆盖在 `config/assets.json` 的 `dirs` 白名单中，未修改脚本逻辑、路由、登录访问策略、数据库结构或正式版本号。

## 本地复验

在全新归档根目录运行。先准备 [README 所列工具](../../README.md) 与外置 PGlite。三页亮色基线检查见[视觉检查说明](../ui/visual-checks.md)。以下命令使用全新临时输出目录：

```sh
set -e
evidence=$(mktemp -d)
node scripts/build.mjs
node scripts/verify-space-visual.mjs dist "$evidence/screens"
node scripts/verify-browser.mjs dist
node tests/permissions.test.mjs
node scripts/sync-android-web.mjs --out "$evidence/android-web"
node scripts/verify-android-sync.mjs --out "$evidence/android-web"
```

## 发布前复核与回退

1. 保留当前正式版本。获准发版前，须统一核对 `config/version.json`、`_headers`、`sw.js`、`lib/core/navigation-assets.mjs` 预取列表，以及 `index.html`、`reader.html`、`study/index.html`、`login.html` 中对 `tokens.css`、`components.css` 与四份局部样式的 `?v=` 缓存参数（现阶段新建和接入样式均未附带版本号，上线前需一并对齐刷新策略），并在真实网络与服务环境下核对旧缓存升级及 `verify-live` 资源清单。
2. 先用隔离测试账号在 Android/iOS 真机复核系统软键盘、输入法、安全区、横向切屏与原生 WebView 返回/文件选择器；远端工作流、正式站、`verify-live`、真实邮件与 APK 构建发布均未在本轮执行。
3. 如需分窗回退，可在独立恢复分支上对相应合并节点执行 `git revert -m 1 <合并SHA>`：
   - 撤回 D 时，同步评估 `tests/login-security.test.mjs` 与 `scripts/verify-browser.mjs` 对应登录页断言；
   - 撤回 B/A/C 时，同步移除 `scripts/verify-browser.mjs` 中新增的对应场景与标记检查；
   - 全量回退至第一轮候选，可直接从基线 `020288098288539f667bc18b95c90bee05909b5f` 另建恢复分支验证。保留所有工作树与历史记录，不删除本机数据。
