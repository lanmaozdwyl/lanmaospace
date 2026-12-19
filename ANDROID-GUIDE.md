# 安卓与手机端维护
核对日期：2026-12-11；以远程 main 和实际构建/发布结果为准。

## 手机网页
公开主页和手记使用独立导航。登录后的应用底栏包括书房（`/desk.html`）、阅读（`/reader.html`）、专注/学习空间（`/study/`）、我的（`/space.html`）与“更多”（自然声音、留言板、账号安全、设置头像、私人笔记、明暗切换及退出）。820px 以下显示，桌面保留原导航。菜单使用原生 `dialog`，支持返回/关闭和焦点恢复；表单输入导致视窗缩小时隐藏底部栏，预留手势安全间距。

专注数据与学习记录以账号为命名空间，只保存在当前浏览器（WebView），不提供跨设备同步；今日次数按本机日期，累计分钟保留。网页 `sw.js` 保持最小壳缓存（离线提示与图标/主样式），不缓存登录链接或用户数据。

## Android 原生壳（v1.3+）
1. **原生底部导航栏与 4 标签 WebView 保活**：
   - `MainActivity` 原生渲染底部导航（书房 / 阅读 / 专注 / 我的 / 更多弹窗），并为 4 个主标签分别按需懒加载、以 `View.INVISIBLE` 保活对应的 `WebView`（不调用 `onPause()`，保留滚动位置、专注计时与伴读声音）；再次点击当前标签页可回到对应入口或平滑回顶，按系统返回键在标签根页退回书房。
   - 浏览器中仍使用 `mobile-nav.js` 的网页底栏；App 内通过 `LanmaoAndroidApp/1.3` UA 与 `native-bridge.js` 自动隐藏重复网页 `.mobile-dock`，进入 `#view-reader` 阅读正文、`focus-zen-active` 禅定模式或软键盘弹出时自动收起原生底栏。
2. **本地优先内置运行时（Local-First）**：
   - 构建前运行 `node scripts/sync-android-web.mjs` 将网站运行时文件与 12 套伴读音频打包到 `android/app/build/generated/webAssets/web`。
   - `OfflineAssetResolver` 同时接管 `WebViewClient` 与 `ServiceWorkerControllerCompat`：无论在线还是离线，优先从内置资产包响应书房、公开主页、文章、阅读器、学习空间、脚本/样式与 `/audio/*.mp3`（保留 `Range` 与 `/sbproxy` 走网络），消除在线 `no-cache` 校验与 `.html` 308 跳转耗时；离线访问 `/login`、`/memo`、`/account`、`/profile` 等需联网路由时映射回 `offline.html`。因此网页端更新需同步重新打包发版 APK。
3. **本机数据与文件导出**
   - 原生 WebView 仅在应用内打开 `https://lanmaospace-app.pages.dev`，在线与离线共用同一来源的书架和学习记录。外部 HTTPS、QQ 和邮箱链接交给系统应用。拒绝 HTTP、混合内容与本地 `file://` 访问。
   - `LanmaoFiles` 只接受可信来源主框架的导出请求，每块最多 64 KiB，每个文件最多 64 MiB。原生端校验字节数并关闭输出流后才返回 `done`。超限书架按书分卷，学习记录只放在第 1 卷。单本仍超限时需用户确认，跳过的书目记入首卷的 `omittedBooks`。
4. **后台伴读播放、专注倒计时与低功耗休眠**：
   - 通过独立通道 `LanmaoNative` 将网页主题、底栏显隐、专注钟与各标签伴读状态同步到原生 `LanmaoForegroundService`（`foregroundServiceType="mediaPlayback"`），仅对单一专注归属标签下发全暂停、对其余标签仅暂停伴读，避免多实例双次切换竞态；仅在 `ambientPlaying` 时持有 `PARTIAL_WAKE_LOCK`（最长 4 小时兜底超时），纯专注计时依赖 `FocusAlarmReceiver` 闹钟唤醒与通知栏原生倒计时并释放 WakeLock，降低 Doze 耗电。
   - `MainActivity` 通过 `LanmaoNativeBridge.setTabVisible(...)` 在切换标签、页面加载完成及退入/回到前台时向各标签同步 `shellPaneActive` 与 `lanmao-pane-visibility` 事件，使隐藏标签页停绘声景 Canvas 动画并撤掉独立 1 秒计时器；应用退到后台（`onStop()`）时仅对未播放音频、未承担当前计时且无在途文件导出的空闲 `WebView` 调用 `onPause()`。
   - 使用 `FocusAlarmReceiver` 结合 `AlarmManager` 调度后台/锁屏结束提醒（按 `endTime` 去重，前台已由网页发声时不重复响铃）；兼容 Android 13+ `POST_NOTIFICATIONS` 运行时权限与 Android 14 动态广播 `RECEIVER_NOT_EXPORTED`。
5. **动态深浅色系统栏与返回键层级**：
   - `native-bridge.js` 监听 `data-theme`、`data-reader-theme` 与系统 `prefers-color-scheme`，实时把实际页面背景色与深浅模式回传 `MainActivity` 调整状态栏、导航栏与原生底栏色彩及图标亮度。
   - 系统返回键按顺序关闭：原生“更多”弹窗 -> 网页弹窗 `dialog` -> 专注禅定模式 -> 悬浮番茄钟 -> 阅读抽屉 -> 阅读正文返回书架 -> 当前标签历史后退 -> 返回首页标签 / 退出应用。
6. **版本更新检测与国内直连闭环（`AppUpdateChecker`）**：
   - 启动与回到前台时优先检查站点配置（`config/version.json`）与边缘发行元数据（`https://lanmaospace-app.pages.dev/lanmaospace-release.json`，由 Cloudflare Pages `_worker.js` 流式反代 GitHub Release `lanmaospace-release.json`）；若边缘元数据不可用再兜底查询 GitHub API，并在校验通过后优先走 `https://lanmaospace-app.pages.dev/lanmaospace.apk` 国内直连下载。完成一次有效检查后，30 分钟内不会再次自动检查，手动查询可复用进行中的请求。
   - 安装包的版本、地址和发布说明取自同一来源。网页先更新时等待安装包，查询失败时提示稍后再试。低于最低兼容版本且可获取兼容包时才强制提示，避免无法继续操作。忽略版本后清除对应的提醒。
   - 原生“更多”菜单提供「检查版本更新」手动入口，展示当前安装版本号并立即检查最新版本状态。

## 阅读器兼容与内存管理

- 安卓壳加载内置脚本、图片等资源时跳过网络状态查询。需要联网的页面和找不到内置文件的主页面仍会检查网络。注入脚本在当前 Activity 内复用，启动时的更新检查由首次 `onResume` 触发。
- 首次打开 PDF 才加载阅读组件。页面和 PDF Worker 共用 `lib/pdf-compat.mjs`，按需补齐 `Promise.withResolvers` 和数组的 `at`。Worker 无法启动且缺少 `structuredClone` 时，可通过 `MessageChannel` 在页面内传递消息。旧版 WebView 仍需支持 JavaScript 模块和组件使用的语法。升级 `lib/pageflipopen/pageflipopen.js` 或 `pdf.worker.mjs` 时应保留本地兼容改动，同步检查两端引用的版本。
- 浏览器报告的设备内存不超过 2 GB，或 WebGL 2 无法初始化时，使用 Canvas 2D 单页模式。页面图像缓存同时限制页数和累计像素。低内存设备最多 3 页、4 × 1024² 像素，其他窄屏或触屏设备最多 6 页、8 × 1024² 像素，其余设备最多 10 页、16 × 1024² 像素。显示画布另有限制，缓存上限不能用来推算整个进程的内存占用。
- 文本解析线程空闲 60 秒后释放。离开阅读标签或收到系统内存压力通知时，阅读器也会回收空闲线程、远处的章节副本、长卷视口外远章及当前视图以外的 PDF 页面缓存。只有保存成功且可从本机数据库重读的正文才会卸载。临时阅读的文件仍需另存原件，退出应用后可能丢失。
- 长卷连续滚动限制同时挂载的章节窗口（常规 8 章、<=4GB 内存设备 6 章，内存告警进一步收紧至 4 章），上下滑动按需加载并同步补偿 `scrollTop`，并对 `.scroll-chapter-section` 启用 `contain: layout style`、缓存手势舞台左边距与 `scroll` 回调去重，减少触控与滚动重排。

## 本地打包前置命令
```powershell
node scripts/sync-android-web.mjs
cd android
gradle :app:assembleDebug --no-daemon
```

## 稳定签名与发布
release 不再回退调试签名。GitHub 工作流（`.github/workflows/build-apk.yml`）先执行 `node scripts/sync-android-web.mjs`、`verify-android-sync.mjs`、安卓桥接与同步单测及 debug 编译，四个签名 Secrets 齐备后才生成并发布签名 APK（`v1.3.<run_number>`，递增 `versionCode`），同时动态定位 `apksigner` 验签并产出 `lanmaospace.apk.sha256` 与 `lanmaospace-release.json` 一并上传至 Release，供站点 `_worker.js` 反代查询与国内直连升级。

本机准备与 Secrets 管理方式不变：执行 `python scripts/setup-android-signing.py` 生成受 Windows DPAPI 保护的密钥库；不可每次重新生成密钥，否则无法覆盖更新。

## 真机验收清单
- 首次开始专注或播放白噪音时正常弹出通知权限申请（Android 13+），授权后通知栏显示倒计时与“暂停”按钮；点击“暂停”能正确同步暂停网页计时与声音。
- 锁屏状态下等待小憩/专注结束，能收到后台提醒通知；切回前台不重复响铃。
- 飞行模式下打开 App：书房、`/reader`、`/study/` 与 12 套自然声音可正常打开使用；访问 `/memo` 或 `/login` 时安全显示离线提示页。
- 明暗外观切换时状态栏与底部手势栏颜色及图标对比度同步变化。
- 导入 TXT、Markdown 和 PDF 后，分别检查保存成功、取消、写入失败和分卷中断。逐卷导入后核对原书、进度与划线。单本超限时取消操作应保留原书且不创建文件。
- 用 307 页的 PDF 在目录选中第 301–307 页，跳到末页，返回书架再打开，核对页码和画面。分别在普通单页和 3D 模式下检查滑动、缩放与旋转屏幕。
- 开启伴读后切出阅读标签再返回，核对声音、正文和进度。模拟写入失败时，在同一次运行中从书架重开临时导入的书，确认仍能阅读。
- 打开目录或排版面板后按系统返回键，验证正文能翻页、滚动或缩放，再按一次应回书架。外部 QQ 链接应交给系统应用。
- 从书房两次进入「今日复习」，确认能打开问题或无到期卡提示，已填写的答案保持不变。
- 在专注计时结束、切换学习阶段和重复点击通知暂停时，核对统计、剩余时间和下一轮提醒。
- 切离带有动态声景视觉动画的学习/首页标签进入阅读页并息屏/退至后台，确认音频或专注计时仍不断流；仅开纯番茄钟息屏等待到点提醒正常触发，唤醒后时间与统计准确。
- 长卷连续滚动模式连续下翻 10 章以上并回滑重读前章，确认无页面跳动、划线/书签定位准确且滑动流畅。
- 点击原生“更多 → 检查版本更新”确认直接命中站点发行元数据与国内 APK 下载地址；深色模式下打开首页右上角悬浮番茄钟，确认“开始专注”保持蓝底白字且与“伴读联动”按钮区分清晰。
