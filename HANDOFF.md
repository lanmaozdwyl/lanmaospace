# 2026-12-29 蓝昴空间本地/远端分叉合并与冲突清零

在临时集成分支 `codex/space-merge-20261229` 基于本地 `main@9e10f84` 合并远端 `origin/main@9a73c92`，解决 5 项显式冲突与 4 项隐性问题，验证全绿后快进回 `main` 并清理临时分支：

- **5 项显式冲突解决**：
  - `.github/workflows/build-apk.yml`：合并 `paths`（保留 `journal/**` 与 `_headers` / `_routes.json` / `_redirects` / `manifest.json`），将 `permissions: contents: write` 下放到 `build-apk` job 级，保留 Android 桥接/策略/同步单测、动态 `apksigner` 查找及 `lanmaospace-release.json` 生成与上传。
  - `focus.js`：保留本地后台停 1Hz 定时器、`AudioContext` 自动 `suspend()`、`queuedPause` / `{type:'pause', endTime}` 处理与 `lanmao-pane-visibility` 监听，合入远端 `dayAt` 与 `renderDaily()` 每日专注时长统计图。
  - `lib/home-study.mjs`：保留本地 `READER_BOOK_PROGRESS_KEY` 多书阅读进度兜底与存储监听，统一 `focus.mjs` / `review-cards.mjs` 版本后缀至 `?v=20261229a`。
  - `robots.txt`：合并公开个人主页/手记入 sitemap、书房 `/desk` 与账号页 `noindex` 说明，以及 `/sbproxy` 只读断连重试的技术事实注释。
  - `study/reviews.mjs`：保留切回 `#review` 时保留当前作答与展开状态的修复，统一模块引用至 `?v=20261229a`。
- **4 项隐性修复与一致性闭环**：
  - **`S-P1-1`（`lib/focus.mjs`、`tests/focus.test.mjs`）**：在 `{type:'pause', endTime}` 置停前调用 `stopCredit(s, now)`，补齐 `tests/focus.test.mjs` 沙盒 `dayAt` 注入及「通知暂停后 `reset` 不丢已专注时长、重复/过期暂停不重复计入」回归单测（普通专注与学习计划双路径）。
  - **`S-P1-2`（`scripts/verify-browser.mjs`）**：将 `'study daily stats chart reflects focus history'` 入口由 `'/'` 改为 `'/desk.html'`，保留 `'resume paused focus despite bad book history'` 属性等待稳定性修复。
  - **`S-P1-3`（`.github/workflows/checks.yml`、`tests/test-environment.test.mjs`、`tests/seo-policy.test.mjs`）**：在 `paths-ignore` 中 `**/*.md` 后追加 `!content/**` 放行公开手记触发 CI，补齐 CI 断言及 `content/*.md` ↔ `journal/*/index.html` / `index.html` / `_headers` / `config/assets.json` / `sitemap.xml` 同步校验。
  - **`S-P2-1`**：全仓 7 处运行时 `focus.mjs` 导入及修改链路（`navigation-assets.mjs`、`focus.js`、`study.css`、`study.js`、`reader.js`、`helper.mjs`、`reviews.mjs`、`card-manager.mjs`、`home-study.mjs`、`study-backup.mjs`、`review-cards.mjs`、`ambient-mixer.mjs`、`ambient.js`、`reader-audio.js`、`app-shell.mjs`、`mobile-nav.js` 及相关 HTML）统一升至 `?v=20261229a`；`config/version.json` 推进至 `webVersion: "2026-12-29.1"`，`package.json` 对齐 `"2026.12.29"`；`_redirects` 补齐 `/lanmaospace.apk.sha256` 302 规则；`tests/site-config-consistency.test.mjs` 覆盖 `_routes.json` / `_worker.js` / `_redirects` 三处发行端点（含 `/lanmaospace-release.json`）及版本格式一致性。
- **实测验证与线上生产一致性（截至 `2f27f50`）**：
  - `node scripts/build.mjs`（含 Temurin JDK 17）：146 个 JS 语法检查通过，默认清单 47 个测试文件 **584/584** 全绿通过。
  - 本机隔离版 `@electric-sql/pglite@0.5.14`：`node tests/permissions.test.mjs` **336/336 PostgreSQL 权限与迁移检查通过**。
  - 隔离版 `playwright@1.62.1` + 本机 Chrome 159：`node scripts/verify-space-release-gate.mjs dist <tmp> --strict-cache` **45/45** 通过（`unversioned=0, missingUiPages=0, offlineGaps=0, navMismatches=0`）。
  - `node scripts/verify-browser.mjs`：**66/66** 场景全绿通过（含 `study daily stats chart reflects focus history` 与 `resume paused focus despite bad book history`；`2f27f50` 已为多标签场景后台 `waitForFunction` 显式添加 `{polling: 50}` 修复 CI 假超时）。
  - `node scripts/sync-android-web.mjs --out <tmp> && node scripts/verify-android-sync.mjs --out <tmp>`：**145/145** 文件一致（13.94 MB）。
  - GitHub Actions 远端全绿：`Website checks` run `52598730132`（`2f27f50`）全部 3 个 job（`checks`、`deploy-pages`、`verify-live`）`success`；`Build Android APK` run `52558185205`（`32e4ec0`）`success`，发布 `v1.3.40`（`versionCode: 140`、`webVersion: "2026-12-29.1"`、`apkSize: 10171974`）。
  - 本机正式站只读复验：`https://lanmaospace-app.pages.dev/lanmaospace-release.json` 返回 `v1.3.40` / `webVersion: "2026-12-29.1"`，`/config/version.json` 返回 `webVersion: "2026-12-29.1"` / `schemaVersion: "2026-12-13.1"`；`node scripts/verify-db.mjs` **PASS（`2026-12-13.1`，14/14 核心表、17/17 接口）**；`node scripts/verify-live.mjs` 耗时 **13.7s**，**136/136 项页面及静态/音频资源全部 `MATCH HTTP 200`**。此前 25s 超时系单次外网瞬时抖动叠加上层调用截断，非脚本或部署滞后问题（脚本本身已有 `[12s, 24s, 40s]` 重试与 `135s` 总超时）。
  - 未在本地打包 APK 或进行真机实测（已由 GitHub Actions `Build Android APK` 完成签名构建与发版）。

# 2026-12-18 蓝昴空间个人主页本地验收

基于 `04d3ee2` 及其之前的书房和安卓改动。本轮只改测试和交接记录。复建后逐文件对比通过，浏览器验收与最终构建的网站内容一致。

- 构建与回归通过 573/573，含 Java 17 的安卓更新判断。临时目录中补齐了本机残缺的 JDK 17 配置、时区和编译符号数据，未修改系统 Java。Node 22.24.0 提示部分 JS 未显式指定模块类型，CI 配置为 Node 24。
- Playwright 1.62.1 与本机 Chrome 159 通过 65 个场景。新增 320px 访客从书房登录页返回主页、登录后定位到留言区，以及 768px 导航、空搜索和文章主题延续。公开主页与三篇手记的 57 处站内引用均可解析。
- 发布检查通过 45/45，覆盖 15 页的 390×844 明暗模式和 1440×900 亮色模式。严格缓存检查未发现缺少版本的 UI 引用、离线资源缺口或导航不一致。
- 临时 PostgreSQL（PGlite 0.5.14）通过 336 项权限与迁移检查。浏览器使用合成会话，不涉及真实账号、在线数据库或真实邮件。
- 修复测试缺少文件读取导入、旧导航文案、删除按钮绑定断言和仅含划线的备份等待进度提示问题。现在检查取消及确认删除的实际行为，并核对双标签恢复后的本地划线和两份导出。
- 安卓网页资源 145/145 一致。Gradle 与 Android SDK 组件下载未完成，设备列表为空。未打包、未在真机上验证耗电或阅读流畅度，未验证线上更新下载。未推送或部署。主页介绍和三篇手记仍待站主审阅。

# 2026-12-18 蓝昴空间个人主页第一版

- 根路径与 `/journal/<slug>/` 独立加载，无需会话。介绍、近况和三篇手记为待站主审阅的本地初稿。未公开私有书架、成员资料或备忘录。留言仍在登录后的书房。
- 原首页迁移至 `/desk.html`，线上干净地址为 `/desk`。应用导航保留内部键 `home` 指代书房，安卓和已安装的网页应用以书房为启动目标。公开页不挂载应用导航。旧的专注、自然声音锚点转往学习空间。
- 写作与生成方式见 [README](README.md#个人主页与写作)。本轮遵照暂停测试的要求，仅做静态检查。未运行单测、登录与阅读回归、视觉验收、安卓打包或发布。

# 2026-12-18（续）安卓国内直连更新闭环、深色番茄钟对比度与发版流程

- **国内直连应用内更新**：`_worker.js` / `_routes.json` / `_redirects` 新增 `/lanmaospace-release.json` 边缘代理，`.github/workflows/build-apk.yml` 在构建签名 APK 后自动生成并随 Release 附带 `lanmaospace-release.json`（含 `version`、`apkUrl`、`apkSize`、`sha256` 等）；`AppUpdateChecker.java` 优先读取站点发行元数据再兜底 GitHub API，并统一优先通过 `https://lanmaospace-app.pages.dev/lanmaospace.apk` 发起下载；`AppUpdatePolicy.java` 新增 `isTrustedReleaseDownload` 认可站点边缘 APK 地址。
- **深色番茄钟按钮对比度**：`style.css` 在系统暗色（`@media (prefers-color-scheme: dark)`）与手动暗色（`body[data-theme="dark"]`）下为 `.pomodoro-act-primary` 补齐 `#0071e3` / `#ffffff` 覆盖、提升 `.pomodoro-act-ambient` 与 `.pomodoro-mode-btn` 对比度，并对齐全站 9 份页面 `style.css?v=20261218a`（`offline.html` / `404.html` 维持 `/style.css` 不破坏离线预缓存）。
- **APK 发布流程加固**：`.github/workflows/build-apk.yml` 增加 `tests/android-native-bridge.test.mjs` 与 `tests/android-sync.test.mjs` 预检，并改为动态查找 `$ANDROID_HOME/build-tools` 下的 `apksigner` 验签。
- **验收状态**：按暂停测试要求，本轮仅完成 `node --check`、JSON 解析、CSS 规则结构静态检查、Java 括号配平与 `git diff --check`，已补写 5 处单测但尚未执行，未构建 APK、未操作真机、未推送远端。

# 2026-12-18 长卷阅读流畅度与安卓后台耗电控制

本轮聚焦“安卓耗电控制 + 阅读器滑动/长卷流畅度”两项代码优化：
- **安卓耗电控制**：`LanmaoForegroundService` 改为仅在播放伴读声音时持有 `PARTIAL_WAKE_LOCK`，纯专注计时依靠 `FocusAlarmReceiver` 闹钟与原生倒计时、释放 WakeLock；`MainActivity` + `native-bridge.js` 向原生隐藏标签页与退入后台时分发 `setTabVisible`（`shellPaneActive` / `lanmao-pane-visibility`），使 `lib/ambient-visual.mjs` 停止不可见 Canvas 循环与逐帧重测尺寸、使无子框架订阅的 `focus.js` 切换为单次到期唤醒；`MainActivity.onStop()` 仅暂停无声景/无专注/无在途导出的空闲 WebView；`AmbientPlayer`（含共享上下文的多轨引用检查）、`focus.js` 提示音与 `reader.js` 翻页声在空闲后自动 `suspend()` `AudioContext`。
- **阅读器流畅度**：`reader-gesture.js` 将 `getBoundingClientRect()` 缓存至 `touchstart`；`reader.js` 为横向滑页提前设置 `will-change: transform` 并在动画后回收、长卷连续滚动启用双向章节窗口（常规 8 章 / `deviceMemory <= 4` 为 6 章 / 内存压力 4 章）与 `scrollTop` 同步补偿、段落锚点二分定位、`updateFooterInfo`/`updateSlider` 去重、隐藏菜单时跳过书签 DOM 重算；`reader.css` 对 `.scroll-chapter-section` 启用 `contain: layout style`。已同步更新页面 `?v=20261218a` 静态资源版本。
- **验收状态**：按暂停测试要求，本轮仅完成 `node --check` 与 `git diff --check` 静态检查，已补写 5 组回归单测用例但尚未执行，未构建 APK、未操作真机、未推送远端。

# 2026-12-17 安卓启动与长文档阅读优化

本轮保留原有数据库格式。安卓壳减少重复的联网查询和脚本读取，书架按变化更新卡片。长目录每组最多 100 项，低内存或无法初始化 WebGL 2 的设备使用单页 PDF。缓存限制、兼容补丁和验收步骤见[安卓维护说明](ANDROID-GUIDE.md#阅读器兼容与内存管理)。

本地仅做语法与差异检查。新增的书架筛选与排序、307 页 PDF 跳转与恢复、临时书籍保留等用例尚未运行。未构建 APK、真机验收或发布，旧版 WebView 的兼容范围和性能收益待实测。

# 蓝昴空间网站第四轮 · 本地集成候选

- 先看[第四轮集成记录、复验与回退](docs/parallel/space-r4-integration.md)。在第三轮候选基础上，已将 `lib/ui/tokens.css`、`lib/ui/components.css` 与局部样式（`memo-start.css`、`tools-start.css`、`fallback-start.css`）接入 `memo.html`、`tools/index.html`、`404.html` 与 `offline.html`，清除兜底页内联样式并修复暗色按钮对比度，至此全站 11 个运行页面全部统一至 `--lm-*` 体系。
- 全站 11 个 HTML 共 33 处 `lib/ui/*.css` 引用已统一对齐 `?v=20261215a`，`sw.js` 升级至 `lanmaospace-shell-v3` 补齐离线样式预缓存，`config/version.json` 升级至 `webVersion: "2026-12-15.1"`。
- 新增全站 11 页 33 组深浅色首屏与发版一致性门禁 `scripts/verify-space-release-gate.mjs`（见[全站发布门禁](docs/ui/release-visual-gate.md)）与默认单测 `tests/release-gate.test.mjs`，`--strict-cache` 严审已归零通过；未修改主分支或推送远端。

# 蓝昴空间网站第三轮 · 本地集成候选

- 先看[第三轮集成记录、复验与回退](docs/parallel/space-r3-integration.md)。在第二轮候选基础上，已将 `lib/ui/tokens.css`、`lib/ui/components.css` 与局部样式（`account-start.css`、`profile-start.css`、`space-start.css`）接入 `account.html`、`profile.html` 与 `space.html`。
- 新增全站 21 组深浅色首屏与 `?v=` 缓存审计门禁脚本 `scripts/verify-space-r3-gate.mjs`（见[门禁说明](docs/ui/r3-visual-gate.md)），并在 `scripts/verify-browser.mjs` 补充账号脱敏与头像预设深色回归场景。
- 当前 7 个页面共 21 处 `lib/ui/*.css` 引用均尚未附带 `?v=` 缓存参数；正式发版前须统一对齐 `config/version.json`、预取列表并用 `--strict-cache` 检验通过。未修改服务端逻辑、权限或主分支。

# 蓝昴空间网站第二轮 · 本地集成候选

- 先看[第二轮集成记录、复验与回退](docs/parallel/space-r2-integration.md)。在第一轮候选基线上，已将 `lib/ui/tokens.css`、`lib/ui/components.css` 与四份页面局部样式（`home-start.css`、`shelf-start.css`、`study-focus.css`、`login-start.css`）分别接入 `index.html`、`reader.html`、`study/index.html` 和 `login.html`。
- 主要可见改进：首页 390px 宽主次入口层级与深色日晕淡边、手机书架 390×844 首排未读与返回已读进度避开固定工具栏、学习页计时盘湖景衬底与 320/360 窄屏五键底栏避让、登录页移除访客返回首页死循环并统一登录/注册/找回切换体验。
- 协调了 `tests/login-security.test.mjs` 与 `tests/mobile.test.mjs` 对登录页顶栏的旧回环断言，并在 `scripts/verify-browser.mjs` 补充四页首屏与书架进度遮挡长期回归用例。未修改服务端逻辑、权限、版本号或主分支；上线前需统一核对 `lib/ui/` 样式 `?v=` 缓存参数、预取列表与真机软键盘/WebView。

# 蓝昴空间网站第一轮 · 本地集成候选

- 先看[集成记录、复验与回退](docs/parallel/space-r1-integration.md)。页面仅接入 reader.html，原有 CSS 后依次加载 tokens 和 components。当前全站变量供后续复用，首页及学习空间仍沿用原样式。
- 进度模块为必需资源。预加载和动态导入路径必须一致。保留既有记录和版本 2 备份。上线前重新核对缓存、首屏预取、真机软键盘和 WebView。
- 测试用 Node 24、Python 3、JDK 17+、外置 Playwright 与 PGlite。必要时分别配置成员页的 LANMAO_CHROME_BIN 和 Playwright 的 CHROME_BIN。旧 GitHub 第一轮网站测试环境改造仍独立保留。本轮没有合并主分支或发布。

# 2026-12-14 手机导航与慢加载

- 浏览器和 PWA 由 `lib/app-shell.mjs` 统一处理页面切换。首次进入子页超过 160 毫秒显示目标提示，8 秒后可选择继续等、重试或返回。子页就绪即撤去提示。断网错误页或离线替代页不进入成功统计，重新加载只替换未成功的目标页，保留最近一次选中的书和章节。原生多 WebView 仍由安卓端接管。
- 同页底栏避免重新请求文档。学习区子页切换章节只由外层记录一次历史，返回时恢复进入小节前的位置。隐藏页不再重复接收相同的可见状态。导航计时仍以框架加载和绘制机会为准。
- 首页有计时或复习任务时，第二个按钮可继续阅读或打开书架。手机端为伴读播放条留出空间，收起后不因滚动和切页出现。未改声源、计时存储和账号权限。
- 12 月 13 日用中兴手机测试的是下节所列功能。本节导航和播放器布局在隔离的桌面 Chromium 手机视口测试，设备真机和原生 APK 仍需分别验收。

# 2026-12-13 手机首页、专注与书架

- 首页顶栏保留计时、搜索与主题切换。计时弹层可用 Esc、移走焦点或点外部收起，实际计时仍由原有模块管理。首页插图和图标在 `images/lanmao-lake.svg`、`images/lanmao-icons.svg`。学习区保留打开书架和复习入口，在手机窄屏上调整计时盘和按钮间距。
- 书架两处文件选择器走同一导入流程。推荐卡和下方书目复用封面，未开始、已开始但不足 1% 和已读进度分别展示。书架、书内检索、找书和复制书摘等弹窗跟随阅读配色，不受系统深色输入框样式干扰。
- 各入口先延迟加载 `lib/browser-basics.js`。仅在缺少原生实现时补充自有属性判断和安全随机编号。后者要求安全上下文和系统随机数。留言审核的异步初始化放在函数内，让较早的 Chromium 可以加载模块。
- 中兴 Android 10 浏览器的 Chromium 87 内核已用隔离测试账号检查首页、计时面板、站内搜索、学习区、书架和示例书。可见页面为 360 × 665，键盘弹出后仅余 409 像素高。未安装测试 APK，真机未选取个人文件。`scripts/verify-browser.mjs` 用临时文件测试导入和主题切换。测试端口和设备截屏均不随站点发布。

# 2026-12-13 学习区首开、书架备份与跨页划线

- `study/study.js` 先绑定本机保存，随后加载学习助手。没有有效学习计划时不读取计划字段。助手暂时不可用时仍可保存目标和复盘，账号退出后延迟返回的模块不会重新打开表单。
- `lib/reader-records.mjs` 负责读取和校验个人书架记录。划线增删、删书和备份恢复按账号操作最新内容。可用时通过 Web Locks 串行写入，不支持时仍会在写入前重读，不能保证两个窗口同一瞬间写入时的互斥。接到其他窗口的存储变更以及从浏览器历史恢复时刷新列表。
- 恢复优先保留已有划线，不因 500 条上限截短本机旧记录。超限、资料不完整、排版或阅读位置无效、无法写入本机时在书架保留结果提示。PDF 按本地导入规则检查文件头，不等于逐页验证可读性。翻页音和硬件音量键保留当前设备的设置。
- 导出时读取最新书签和划线。部分行损坏时可读的行仍可导出，`readerRecovery` 另存异常记录所属字段的原始字符串，供手工恢复，不会自动覆盖正常记录。若本机数据不能安全合并，停止相应写入并提示保留原备份。备份是明文 JSON，不能放入仓库。
- 书架在 820 像素及以下按宽度排列搜索、排序、视图、备份与在线找书。视图选择支持方向键和 Home、End。深色书架提高文字对比度，阅读正文仍沿用原配色。
- 首页复制 QQ 和阅读器复制书摘均核对真实结果。拒绝剪贴板权限时可手动复制，书摘关闭后清空临时文本。浏览器检查使用合成材料和隔离账号。声景测试按当前音频节点连接方式和折叠菜单操作，未改音源或播放逻辑。

# 2026-12-13 声景收藏云同步（Phase 4）

- 新增纯同步与合并模块 `lib/ambient-favorites-sync.mjs`（支持时间戳优先合并、`deletedAt` 90 天墓碑去重、50 条有效收藏上限与 `42P01`/`PGRST205` 缺表安全回退），并在 `lib/ambient-mixer.mjs` 中保持 `lanmao_mix_favorites_v1:user:<uid>` 仅存放活跃收藏、墓碑独立存于 `:tombstones` 键，实现登录后自动拉取合并、保存/删除/导入即时推送、离线保留与网络恢复自动重传，跨首页、学习空间与阅读器同步。
- 新增幂等数据库迁移 `supabase/ambient-favorites.sql`（`public.user_ambient_favorites`、`ambient_favorites_owner` 行级权限策略及 `enforce_ambient_favorites_limit()` 触发器校验属主不可变、配置大小与单账号上限），并在 `supabase/schema-version.sql`、`scripts/verify-db.mjs`、`guestbook-admin.js` 与 `config/version.json` 中升级至 `schemaVersion: 2026-12-13.1` / `webVersion: 2026-12-13.9`（`?v=20261213i`）。Supabase 数据库已完成迁移并通过 `npm run verify:db`（`schemaVersion: 2026-12-13.1`，14 张核心表）。

# 2026-12-13 声景可视化与空间音效（Phase 3）

- 新增纯空间映射模块 `lib/ambient-spatial.mjs` 并在 `AmbientPlayer`（`lib/ambient.mjs`）的音频图谱中按能力渐进串联低通滤波器（`BiquadFilterNode` 模拟距离空气吸收，1400 Hz–20000 Hz）与立体声声像节点（`StereoPannerNode`）。在首页和学习空间「微调声景」中可随时开关「空间音效」，内置 9 组声景的默认方位预设，支持独立调节两层伴奏的左右方位与远近距离并随混音收藏保存。
- 新增极简可视化模块 `lib/ambient-visual.mjs`，在 `.mix-landscape` 底层按当前声景与动态天气阶段绘制低对比度雨滴、车窗光影、篝火火星、波浪、林间光斑或禅意涟漪（30fps 节流，支持独立开关；页面切后台自动休眠、触发 `prefers-reduced-motion` 仅绘静帧），统一升级版本号至 `?v=20261213h`（`webVersion: 2026-12-13.8`）。

# 2026-12-13 书籍专属声景与智能场景推荐（Phase 2）

- 新增纯存储模块 `lib/book-soundscape.mjs`，按账号后缀（`lanmao_reader_book_sound_v1:account:<uid>` 与 `lanmao_reader_book_sound_prefs_v1:account:<uid>`）记住每本书的伴读声景、2 层混音与天气/专注渐变/自然起伏开关。开书若处于暂停状态仅静默预选，不自动播放；若正在播放内置声景则平滑切换并发出带「撤回」按钮的轻量提示；若正在播放自备本地或云端音频则绝不打断。删除自定义书籍同步清理关联配置，书架完整备份导出/导入支持 `bookSounds` 按 `updatedAt` 合并。
- 新增零网络规则引擎 `lib/ambient-recommend.mjs`，面向「阅读（read）」「背诵（review）」「刷题（practice）」与全天 4 个时段（清晨/午后/傍晚/深夜）生成可直接试听的声景预设，其中「背诵」严格排除旋律与敲击音轨（`warm-guitar`、`soft-violin`、`study-piano`、`summer-coast`、`temple-bell`、`wooden-fish`）。通过 `ambient-mixer.mjs` 的 `applyPreset` / `applyRecommendation`、首页/学习空间推荐芯片条、学习计划建议卡及阅读器弹窗按钮联动，并统一静态版本号至 `?v=20261213g`（`webVersion: 2026-12-13.7`）。

# 2026-12-13 动态天气、平滑自然起伏与睡眠渐弱

- 新增纯计算模块 `lib/ambient-weather.mjs`，复用现有 16 段已授权音频并辅以轻量 Web Audio 粉噪阵风节点，提供「林间过雨」「过云雨势」「雨势起伏」「海风阵雨」四套闭环气象演变（正常约 45 分钟且每轮有平滑微扰；支持 60 秒缩时试听与手动切换下一阶段）。
- 动态天气在「微调声景」中可随时开关（默认关闭），与「专注渐变」「自然起伏」「α 双耳节拍」正交叠加，跨首页、学习空间、阅读器同步，并随声景收藏保存。额外天气轨与阵风节点仅在开启且播放时按需懒创建，关闭或暂停即停，不增加音频体积。
- 「自然起伏」已由随机跳变升级为多频互质周期正弦波（`driftFactor`）；定时关闭（15m / 30m / 60m）在最后 60 秒（或短定时的最后 20%）平滑余弦渐弱，独立作为增益乘子，不改写本机保存音量 `lanmao_ambient_vol_v1`。

# 2026-12-13 首页搜索与复习入口

- `script.js` 将标题和分类相符的结果排在别名前面。中文输入法选词时不接管按键，切换结果只更新选中项。换词回到首项，软键盘改变列表高度时让当前结果保持可见。回车和点按使用同一个链接，保留外链、下载和跨页切换行为。
- 直接搜索「学习计划」「复盘」「番茄钟」「复习卡」可定位对应区域。搜索「学习备份」进入书架，从「存储与备份」操作。「复习卡」在本机没有卡片时介绍如何用划线提问，有卡但未到期时说明如何查看日期。
- 本地测试在 `scripts/verify-browser.mjs`。隔离账号模拟输入法、短视口和从常驻首页返回学习区的场景。真实安卓输入法的行为仍需在设备上确认。

# 2026-12-13 学习记录、登录页与安卓更新

- `focus.js` 保存失败时优先使用当前页面的计时。其他标签页写入新的计时后会采用新值。首页和学习区读取同账号的未写入状态，暂停后可接续。完成学习计划后「开始新一轮」会开始普通专注，回想时间段保留。
- `study/study.js` 分开读取当天内容、历史和草稿。旧记录无法解析时仍可找回草稿。当日记录损坏时，用户填写新内容并保存之前先单独保留原文。没有足够空间时停止覆盖。备份 JSON 的 `learningRecovery` 只收纳当前账号无法自动恢复的原文，恢复时保留在文件中，不会写入正常学习记录。读取存储本身失败仍会阻止导出。
- 登录页恢复倒计时使用到期时间。浏览器支持 Web Crypto 时，重置邮件的本地计时键按规范化地址摘要区分，避免写入可读邮箱。这不等于加密。输入旧地址时迁移仍有效的历史倒计时。修改注册邮箱会隐藏旧的重发按钮。找回密码链接缺少会话时不再显示新密码表单。
- 安卓更新按可用安装包判断。只更新网页、缺少附件、查询未完成均不能当成已获得新安装包。决策代码在 `AppUpdatePolicy.java`。安装 JDK 17 或更高版本并设置 JAVA_HOME 后，`node --test tests/android-native-bridge.test.mjs` 会一并运行 Java 用例。App 更新对话框、覆盖安装及通知点击仍须真机验收。
- 本地端到端测试使用隔离账号与模拟邮件接口。勿用真实账号制造存储故障，不需要发送真实邮件。

# 2026-12-13 声景与专注渐变

- 首页和学习空间共用同一个播放宿主。子页面通过 `bindMixPanel` 注册本机收藏，离开时解绑。账号切换会清空输入框及已显示的收藏。不要把账号收藏写入公共设置或上传到云端。
- 从阅读器直达时，第一次进入带混音器的页面会用原来的三个播放器接入混音器，避免重复下载或从头播放。阅读器本身保持轻量预设选择。
- 专注渐变默认关闭，开启后在番茄钟或学习计划的专注阶段按实际结束时间计算。前 16% 淡出伴奏，最后 12% 淡回。旋律与敲击层最低为设定增益的 28%，环境伴奏层为 75%，主声不受此开关影响。自然起伏可独立关闭。没有额外的音频文件或定时器。
- 复测使用 `tests/ambient.test.mjs` 和 `scripts/verify-browser.mjs`。浏览器测试用内置录音核对增益、播放次数及跨页收藏，不代表主观听感和安卓实机体验。

# 2026-12-13 PDF 载入、翻页和内存

- `lib/pageflipopen/pageflipopen.js` 在现有打包文件的 Loader、Animator 和 PageFlipOpen 处保留站点定制。升级库时先对照这些修改。静止画面按需绘制，触屏设备预取相邻页，限制单页与缓存总像素。像素预算只计算缓存的画布，不代表整个浏览器的内存占用。
- 翻页在目标图像就绪后进行，快速操作保留最后目的页，关书会结束未完成的解析。只在持久化成功后释放不再需要的 PDF 二进制副本。导入时校验文件头，读取取消后可重新选文件。
- `scripts/verify-browser.mjs` 使用隔离测试书验证延迟页、空闲重绘、大尺寸文档、双页旋转、提前关闭及错误文件。实机缩放、内存峰值和系统文件选择器还需验证。

# 2026-12-13 搜索、PDF 和手机阅读导航

- 书内搜索分批读取，每批最多 12 章。首次显示 40 处，最多保留前 500 处。重复输入、更换图书后停止处理旧结果。检索不再将整本书挂在常驻对象上。保留旧版单章数据库接口兼容路径，无需升级数据库。
- PDF 进度按文档页码计算。拖动松手后提交，由组件确认实际页码。组件载入失败可原地重试。文字阅读的点击层与 PDF 分开，中央点按可调出菜单。
- 目录、书签、划线、搜索改用等宽标签。抽屉打开时阻止音量键翻页，安卓返回调用阅读器自身的关闭逻辑，恢复触控和焦点。浏览器回归使用生成的八页 PDF、长书和 320 像素宽视口，不替代安卓真机验收。

# 2026-12-13 正式站地址和阅读定位

- 当前正式站为 https://lanmaospace-app.pages.dev/ 。从 `f65c1fe` 起按 GitHub Actions 的 `Website checks` 工作流核对 `checks`、`deploy-pages` 和 `verify-live`。旧站及历史部署记录不能代替新站验收。Supabase 的 Site URL 与新域名相符，回跳列表包含新站路径。未改后台，未发送测试邮件。
- 阅读器在章节读取及排版完成后定位，再保存进度。章节读取失败会保留重试目标，换书会取消上一本书的待执行操作。滚动模式按章节单独定位划线和搜索命中，清除搜索后保留划线。
- `scripts/verify-browser.mjs` 新增延迟读取、失败重试、快速切换及跨划线搜索用例。用合成书测试，勿打开真实用户数据。旧网址的本机书架需从原浏览器手动导出，再到新站恢复，具体见 README。

# 2026-12-12 Cloudflare Pages 恢复及发布验收

- 提交 `c2334bf` 恢复正式部署，网站版本 `2026-12-12.6`。正式站新版验收覆盖 107 项，结构检查核对 13 张核心表和 17 个接口。安卓发布包 112 个运行文件与构建产物一致，未做安卓真机验收。本节记录这次已验证的版本，后续仍查当前 main 和正式站。
- `scripts/check.mjs` 在启动时报告 Node 版本和并发数，语法与功能测试最多同时运行 4 个进程。错误会阻止构建，配置文件语法错误仅报告文件名。功能测试清单自动与测试目录比对，独立的 PostgreSQL 测试照常单跑。
- `scripts/verify-live.mjs` 从运行文件清单收集网页、脚本、样式与音频。先确认版本，再验内容、脚本类型、页面缓存策略和登录页脚本策略。失败时 `NOT_READY` 表示明确不符，`INCONCLUSIVE` 表示暂时无法核验，两者都不能报上线成功。只涉及维护脚本和文档的版本不需要改运行版本号。没有调整构建命令、域名或付费配置。

# 2026-12-12 云端音频缓存和切换账号

- 缓存实现独立在 `lib/ambient-blob-cache.mjs`，沿用原数据库名和版本，旧页面阻塞、连接意外关闭或读写超时均可退回云端。多个页面在同一毫秒内读写时按事务顺序淘汰，只扫描轻量元数据。
- 云端曲库在命中本机缓存前也会核对登录用户和路径。退出、换号及连续刷新时，过期结果不再交给播放器或覆盖最新列表。没有更改线上数据库、存储桶、配额或清理历史文件。
- 补充浏览器真机内核下的 IndexedDB 阻塞、恢复及版本切换测试。2026-12-12.5 的 GitHub 测试通过，Cloudflare 构建失败，未取得详细日志。已在固定时钟下复现音频淘汰错误，不能据此断定是构建失败的唯一原因。后续以正式站脚本比对结果为准。

# 2026-12-12 跨页面导航、专注计时和浏览器回归

- 无论从首页、阅读器、成员页或资料页进入，浏览器同源保活框架共用一个番茄钟。首次需要时再载入计时模块。原生 Android 仍沿用多 WebView 的原生路径。
- 首页预取与手指点按、键盘聚焦共用 `lib/core/navigation-assets.mjs`。只预取实际带版本号的阅读与学习资源。省流量、离线、慢速连接或隐藏页面跳过空闲预取。留言、混音、首页学习入口和学习页共用会话快照，提交前的身份校验仍单独执行。
- 隐藏子页面不能改变前台的键盘和沉浸状态。回收页面前检查备忘录、动态、头像和留言的待保存状态。修复直接从阅读器开站时的指定章节跳转，以及直接从成员页开站时资料不随目标更新的问题。
- `scripts/verify-browser.mjs` 提供独立浏览器回归测试，使用方法见 README。跳转计时只保留当前页最近 40 次的内存数据，不收集页面参数、个人信息或书名，不上传。正式站校验新增导航模块和 HTML 的资源版本引用。

# 2026-12-12 发布检查、请求重试及本机书架

- 在 Node 22.16 的干净目录中复现 4 项测试因计时器提前退出而取消。保留请求和解析的超时计时器，发布前在 22 和 24 下分别完整构建。Cloudflare 是否上线仍以正式站校验为准。
- 正式站的查询可走备用线路，上传、留言和删除不做自动重放。读写超时分开，切换账号后过期的会话结果不会交给原页面。同源框架复用 SDK 和头像请求。
- 本地书架保留原有按账号隔离的 IndexedDB v2 格式。旧版逐本迁移使用单个事务，失败保留原记录。旧镜像只在缺书时补充。新书优先单写 IndexedDB，旧版兼容路径仍可使用。备份遇到缺失章节或 PDF 时停止，避免生成看似成功的残缺备份。
- 切换章节与 PDF 时丢弃过期响应，读取失败可以重试。后台解析超时自动改用保留的原始数据。复测时用临时账号和测试书验证旧标签页阻塞、迁移中断、连续换书、备份和恢复，勿用真实书架制造失败。
- 本次不改正式库、付费设置或商店资料。阅读资料仍保存在本机，换设备前要先导出备份。

# 2026-12-12 云曲库同步、弱网恢复、请求合并与数据库版本自检

正式 Supabase 项目已同步执行 `supabase/ambient-tracks.sql`、`supabase/guestbook-likes.sql` 与新增的 `supabase/schema-version.sql`：补齐了 `ambient_track_deletions` 队列、8 列新版 `ambient_track_quota()`、原子删除 `ambient_delete_track_atomic`、四项音频触发器及冲突防护，以及 `guestbook_likes` / `guestbook_like_state` / `guestbook_set_like` 点赞接口。

`lib/ambient-cloud.mjs`、`ambient.js`、`reader-audio.js` 同步修复了弱网 `load()` 误判登出清空曲库、Storage 上传阶段断网可续传重试、删除队列清理解耦核验有效曲目避免误删文件，以及同源保活外壳共享曲库查询合并（避免首页空闲预热阅读器/学习页时重复请求）。新增 `supabase/schema-version.sql` 与 `scripts/verify-db.mjs`（`npm run verify:db`），并接入 `scripts/verify-live.mjs` 与店主端审核面板提醒，避免网站发版后数据库版本滞后。

# 2026-12-12 阅读跳转与云曲库弱网恢复

首页预加载阅读器或学习页时，收到的连续跳转只处理最后一次目标。切走后不在后台打开旧目标。本机大书等 IndexedDB 读取完成后定位，已切书时丢弃过期的划线定位。

学习页和阅读器共用云曲库上传逻辑。按账号和音频内容摘要在当前站点的本地存储保留未完成的上传编号、扩展名、大小和阶段，不在重试记录里保存原文件名或音频。上传结果未知时先核对原记录，再选同一文件可继续。换浏览器、换域名、清除站点数据或禁用本地存储后不能保证续接，先检查曲库。缺少 Web Crypto 时只支持本页重试。

登记被数据库明确拒绝后，先核对路径是否仍被引用，再清理本次上传的文件。核对或清理失败会在同一浏览器和账号再次加载曲库或点击重试清理时重试。未确认的网络超时不触发删除。历史遗留可在 Supabase SQL Editor 运行只读脚本 `supabase/ambient-tracks-check.sql`，末两行统计超过 24 小时的未登记音频和缺少文件的曲目，不会自动清除历史数据。此版无需数据库迁移。

# 书架账号隔离与继续上次学习

阅读器在登录会话确认后才读取书籍和记录。同一网址的同一浏览器内，书籍、书签、划线、进度和阅读器偏好按账号分开。此改动没有云同步或本地加密。升级前的共享数据保持原样。旧资料所属用户通过书架「下载旧书架备份」确认并下载，再用「恢复书架备份」导入自己的账号。认领后其他账号看不到旧备份下载入口。

普通书签添加、书签删除和划线删除写入失败时恢复原状态并提示重试。直链和本地 TXT 用同一解码逻辑，兼容 UTF-8、GB18030 和带 BOM 的 UTF-16。直链下载有 25 MB、45 秒上限，可在下载中取消。学习区顶部展示最近一日留下的下一步，并提供当前账号的继续阅读入口及专注钟导航。仅打开书架不会被记作已开始读默认书籍。

# 直链校验、备份写入反馈与学习空间竞态修复

书架备份可用同编号的古登堡正文替换旧书目。恢复提示会列出未写入本机的书籍和记录类型。网络直链校验文本与 PDF，保留手填书名，写入成功后才报告已保存。

学习页跨午夜后首次输入会切换至当天。已有草稿保留原日期，保存后切换。专注钟从已完成阶段进入下一轮时，在同一次存储操作中切换并启动，避免两个页面同时点击后暂停。

# 在线书源、书架备份与学习记录修复

在线找书区把内置短篇标作名著节选，把 Open Library 条目标作无正文书目。古登堡在拿到正文且保存成功后才显示导入成功，旧的占位书目仍可作为书目查看并重新搜索导入。书架备份按 ID 合并浏览器的两种存储与内存数据，并提示缺少正文的 PDF。

学习记录保留原有的本机存储键。复盘历史可按日期浏览，打开今日页面时展示最近一天留下的下一步。保存时合并不同字段，同一字段发生冲突时保留已保存值和本页草稿。

# 学习空间与书架版本标注

学习空间入口为 `/study/`。首页导航、站内搜索与手机底栏指向新页，原首页锚点仍可使用。计时与自然声音沿用首页的模块和本机设置。目标、闭卷回想、下次起点按登录账号和本地日期保存于浏览器。没有新增数据库或跨设备同步。

书架内置作品保留原有书籍 ID 和章节顺序。《小王子》标为站内导读，原始插图和部分段落未收录。《百年孤独》标为五节情节导读，修正开头错字。学习方法内容标为本站笔记。

# 书架恢复与日常操作修复（2026-11-26）

恢复备份时按时间合并阅读进度。时间缺失或相同时保留本机记录。书签按编号补入，保留本机书签与重复项的本机版本。PDF 正文只写 IndexedDB，等事务完成才报告已保存。写入失败仍可临时阅读。专注钟快捷键避开已聚焦的交互控件，存储面板的容量查询独立于持久化申请。

# 伴读声音设置与专注联动（2026-11-25）

首页和阅读器使用相同的本机声音偏好。保留旧音量键 `lanmao_ambient_vol_v1`，新增声音键 `lanmao_ambient_sound_v1`。下次进入页面或通过浏览器返回时恢复设置，播放仍需主动操作。专注钟只暂停由联动启动的声音，手动选播和手动换声可独立控制。音频恢复被拒时取消加载，并允许重试。

# 学术专注钟：专注与休息双场景提示音与后台挂起提醒（2026-11-17）

本节优先于下方历史记录。解决专注/休息计时结束后无明显提示、后台标签页挂起导致静音与用户无法感知的问题（`focus.js` / `index.html` / `style.css` / `tests/focus.test.mjs`）：

1. **Web Audio 双振荡器晶莹钟声合成**（`focus.js`）：
   - 彻底废除旧版仅在 `audio?.state === 'running'` 时才发声的脆弱判断（标签页挂起或闲置后 AudioContext 会自动进入 `suspended`，导致原提示音彻底哑火）；
   - 新增挂起自动唤醒（`audio.state === 'suspended' ? await audio.resume() : ...`）；
   - 区分双场景：
     - **专注达成**：明亮激昂的 4 音上升大三和弦 + 高八度晶莹钟声（C5-E5-G5-C6），正弦基频 + 三角波八度泛音共振，音量饱满且衰减自然（~1.5s）；
     - **休息结束**：舒缓温和的 3 音下行提醒（G5-E5-C5），提醒用户精力已恢复，随时开启新一轮心流；
   - 提示音开启时（点击按钮或按快捷键 `M`），提供 0.3s 轻柔单音试听反馈（`previewChime`）。

2. **后台标签页提醒与多维感知保障**：
   - **动态标签页标语**：倒计时结束时，`document.title` 即刻变更为 `🔔 【专注达成！】蓝昴空间` 或 `☕ 【休息结束！】蓝昴空间`，切回标签页或开启新轮次时自动恢复原标语；
   - **桌面通知兜底**（`sendDesktopNotification`）：在用户点击开始或开启提示音时按需请求 Notification 权限；当页面在后台（`document.hidden`）计时结束时，发送原生桌面弹窗通知；
   - **触觉振动分流**：移动端分别触发 `[200, 100, 200, 100, 350]` 节奏型与 `[150, 100, 150]` 温和型振动。

3. **悬浮番茄钟小面板同步控制**（`index.html` / `style.css`）：
   - 在悬浮卡片顶栏新增小面板独立提示音开关（`#pomodoro-sound-toggle`），与主卡片及快捷键 `M` 100% 状态双向同步，并适配全量深浅色主题。

4. **测试与构建**：
   - `tests/focus.test.mjs` 新增专项回归断言；
   - 全站 351 项测试、语法检查与 clean `dist` 构建 100% PASS。

---

# 存储与备份面板（2026-11-16）

基于 main 5d41a3b 增量添加书架「存储与备份」入口。lib/reader-storage.mjs 独立处理持久化能力/拒绝/错误状态和本站 origin 容量估算；仅主动点击才申请，不保证永久保留。面板内使用独立原生文件输入，复用原书架备份恢复校验，选择文件后关闭弹窗再恢复。reader.js 仅增加模块接入，保留 main 的滚动/TTS/PDF 和 SDK 修复。测试见 tests/reader-storage.test.mjs。手机真实设备仍需验收，勿把结构测试说成安卓实机测试。

---

# 加载与响应速度：defer、缓存反向写法、阅读器滚动重排（2026-11-13）

本节优先于下方历史记录。先量后改，测量结论与否决项写在 `AUDIT.md` 的"加载与响应速度（2026-11-13）"一节，这里只记接手要用的事实。

1. **缓存边界反过来了。** `_headers` 的 `/*` 不再写 `Cache-Control: no-cache`，改成 `public, max-age=300`；文档逐条点名 `no-cache`，`/sw.js` 与 `/memo-config.js` 维持不变。依据是 Pages 对命中规则做拼接：`no-cache` 拼在 `max-age` 之后仍然优先，所以文档安全、静态资源拿到 5 分钟。以前那种"在子路径上加 max-age"的写法依然是错的，`tests/sdk-vendor.test.mjs` 现在两面都拦（`/*` 上不许出现 no-cache；每个页面必须被点名）。
2. **新增页面要做两件事**：在 `_headers` 里给它补 **两条** `Cache-Control: no-cache`——`/名字.html` 和 `/名字`，脚本标签带 `defer`。两条而不是一条，是因为 Pages 默认开 clean URL：`/reader.html` 只回 308，真正被浏览器缓存的是 `/reader` 那条响应，只写 `.html` 等于文档根本没管住（2026-11-13 首次发版线上实测就是这个错，见第 7 条）。这两条都有测试兜着，忘了 CI 会红，不会静默上线。
3. **`_worker.js` 给代理响应显式写 `no-store`**，并删掉转发的 `content-encoding`/`content-length`。`_headers` 实测只作用于静态资源，worker 亲手造的响应没人管——这条是防边缘节点把某个用户的行数据回给别人的。
4. **阅读器长卷滚动改为顶边缓存＋二分定位**，作废点有四：追加新章、`applySettings()`、resize、重渲染。改这个是因为旧代码每个 scroll 事件扫全文档读 `offsetTop`，而同一回调末尾还要写样式，一帧一重排。`updatePaginationMetrics` 里"视口 0 宽就下一帧重测"的自愈循环加了 30 次上限（原来后台标签页会被它 60 Hz 地重排＋写 localStorage）。要再动滚动或分页，先跑 `tests/reader-scroll-perf.test.mjs`，它用读取次数当证据。
5. **10 个页面 22 个脚本标签补了 `defer`**。`memo-config.js` 必须排在读 `window.LANMAO_MEMO_CONFIG` 的脚本前面（defer 与 module 同队列、按文档顺序执行），`tests/script-defer.test.mjs` 盯这个顺序。
6. **10 个页面的 head 里加了 Supabase 域的 `preconnect crossorigin`**，域名与 `memo-config.js` 的 url 由测试钉住不许漂移；换 Supabase 项目时两处一起改。
7. **线上实测结论（两轮发版都取了头）**：`0aa6b38` 之后 13 个文档 URL 全部拼出 `public, max-age=300, no-cache`，静态资源全部是纯 `public, max-age=300`，`/memo-config.js` 的 `no-store` 也活着，设计上已经对齐。第一轮（`7255c07`）只修好了一半：当时只点名 `/reader.html`，而 Pages 的 clean URL 让浏览器实际缓存 `/reader`，那条只命中 `/*`，等于文档仍在被缓存 5 分钟。剩下的开销记一句以免误判：换页时本页面的小资源仍会拿到约 300 字节的 304 校验，只有 `sw.js` 拦截名单里的 `style.css` 稳定 0 字节命中；同 URL 连续 fetch 三次的隔离实验证明 300 秒 TTL 是严格遵守的（第三次 0 B/3 ms），所以这不是缓存配错了，别再去翻 `_headers`。想再快一档只能上内容哈希文件名或扩大 SW 拦截，前提是先解决同名覆盖会把旧版本钉死的问题。

功能测试 342 项通过（新增 `tests/script-defer.test.mjs` 3 项、`tests/reader-scroll-perf.test.mjs` 5 项，`sdk-vendor`/`sbproxy` 各加 1 项）；`tests/permissions.test.mjs` 167 项 PGlite 检查本轮未重跑（改动不涉权限层）。真浏览器验收过：阅读器书架出卡、翻章、长卷从第一章滚到第五章再滚回第一章页眉与百分比同步、分页模式列宽与页码正常，控制台无新增错误。**线上缓存头改动必须发版后实测确认，而且要按浏览器真正加载的 URL 取头**——本地服务器只能复现拼接语义，不能证明 Cloudflare 的行为，第一轮就是靠这一步才发现 clean URL 漏了一半（见第 7 条）。

---

> 2026-11-06 及更早的历史交接记录已归档至 [docs/archive/HANDOFF-archive.md](docs/archive/HANDOFF-archive.md)；早期审查报告与旧提示词已归档至 `docs/archive/`。

## 阅读复习卡练习方式

从划线建卡可选解释、举例、比较。复习后选「还模糊」可以指定卡点和下次问题。「我的复习卡」按卡显示最近五次记录，仅存当前浏览器的当前账号，学习备份沿用原卡格式。旧卡默认解释，旧回答日期未知时按实显示。

## 蓝昴独立商店

商店使用 /store，保留站内登录与 QQ 人工接单。目录快照来自 https://suzhe.ai/api/products ，代理成本参考 https://suzhe.ai/agent ，市场比较参考 https://kaolalink.com/compare 。2026-12-03 共 52 项。标价按采购成本除以（1 减目标毛利率）取最接近目标毛利率且在 5%–15% 范围内的整数元，有代理价优先使用，其余按上游公开采购价估算。成本和费用变更须重新核价；维护、缺货或仅展示的 SKU 关闭商品咨询入口。
维护成本和目标比例用 scripts/store-pricing.json，运行 node scripts/price-store.mjs 生成售价，再运行同命令加 --check 核对。费用须计入总采购成本后再报价。

Muse 邀请助力按单次交付，售价精确到分，其余标价按整数元计算。构建自动核验全部标价，采购成本变化须先更新成本表再发布。

## 商店商品配图

52 项商品对应 39 张去重 WebP，最长边 480px，原矢量图按此分辨率输出。图片源与文件映射记录在 docs/shop-image-sources.json。卡片图片延迟加载并预留比例，失败显示品类标记。图片来源于供货商公开目录，授权范围尚未另行核实。
