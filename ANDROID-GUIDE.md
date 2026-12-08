# 安卓与手机端维护
核对日期：2026-12-08；以远程 main 和实际构建/发布结果为准。

## 手机网页
底部四项主入口及更多菜单：首页（`/`）、阅读（`/reader.html`）、专注/学习空间（`/study/`）、我的（`/space.html`）与“更多”（自然声音、留言板、账号安全、设置头像、店主备忘录、明暗切换及退出）。820px 以下显示，桌面保留原导航。菜单使用原生 `dialog`，支持返回/关闭和焦点恢复；表单输入导致视窗缩小时隐藏底部栏，预留手势安全间距。

专注数据与学习记录以账号为命名空间，只保存在当前浏览器（WebView），不提供跨设备同步；今日次数按本机日期，累计分钟保留。网页 `sw.js` 保持最小壳缓存（离线提示与图标/主样式），不缓存登录链接或用户数据。

## Android 原生壳（v1.2+）
1. **安全与 origin 隔离**：原生 WebView 仅在应用内打开 `https://lanmaospace.pages.dev`（仍保持在线与离线同一 Origin，不破坏原有 `localStorage`/`IndexedDB` 书架与学习记录），外部 HTTPS/QQ/邮箱链接交给系统应用；拒绝 HTTP 和其他未支持协议，禁止混合内容与本地 `file://` 访问。导出桥 `LanmaoFiles` 保留 64MB 分块与白名单校验。
2. **后台伴读播放与专注倒计时前台服务**：
   - 通过独立通道 `LanmaoNative` 将网页主题、专注钟与伴读状态同步到原生 `LanmaoForegroundService`（`foregroundServiceType="mediaPlayback"`），在播放自然声或进行专注计时时申请 `PARTIAL_WAKE_LOCK`（最长 4 小时兜底超时）并在通知栏展示原生倒计时与“暂停”操作按钮。
   - 使用 `FocusAlarmReceiver` 结合 `AlarmManager` 调度后台/锁屏结束提醒（按 `endTime` 去重，前台已由网页发声时不重复响铃）；兼容 Android 13+ `POST_NOTIFICATIONS` 运行时权限与 Android 14 动态广播 `RECEIVER_NOT_EXPORTED`。
3. **动态深浅色系统栏与返回键层级**：
   - `native-bridge.js` 监听 `data-theme` 与系统 `prefers-color-scheme`，实时把实际页面背景色与深浅模式回传 `MainActivity` 调整状态栏和导航栏色彩及图标亮度。
   - 系统返回键按顺序关闭：弹窗 `dialog` -> 专注禅定模式 -> 悬浮番茄钟 -> 阅读抽屉 -> 阅读正文返回书架 -> 网页历史后退 / 退出应用。
4. **内置离线资源兜底与音频零延迟加速**：
   - 构建前运行 `node scripts/sync-android-web.mjs` 将网站运行时文件与 12 套伴读音频打包到 `android/app/build/generated/webAssets/web`。
   - `OfflineAssetResolver` 同时接管 `WebViewClient` 与 `ServiceWorkerControllerCompat`：在线时 `/audio/*.mp3`（非 `Range` 请求）直接走内置包零延迟秒播；离线时（除 `/login`、`/memo`、`/account`、`/profile` 等必须联网路由映射回 `offline.html` 外）自动从内置资产响应首页、阅读器、学习空间、工具导航与脚本/样式，确保断网也能阅读本地书籍、学习复习与听白噪音。

## 本地打包前置命令
```powershell
node scripts/sync-android-web.mjs
cd android
gradle :app:assembleDebug --no-daemon
```

## 稳定签名与发布
release 不再回退调试签名。GitHub 工作流（`.github/workflows/build-apk.yml`）先执行 `node scripts/sync-android-web.mjs` 与 debug 编译，四个签名 Secrets 齐备后才生成并发布签名 APK（`v1.2.<run_number>`，递增 `versionCode`）。

本机准备与 Secrets 管理方式不变：执行 `python scripts/setup-android-signing.py` 生成受 Windows DPAPI 保护的密钥库；不可每次重新生成密钥，否则无法覆盖更新。

## 真机验收清单
- 首次开始专注或播放白噪音时正常弹出通知权限申请（Android 13+），授权后通知栏显示倒计时与“暂停”按钮；点击“暂停”能正确同步暂停网页计时与声音。
- 锁屏状态下等待小憩/专注结束，能收到后台提醒通知；切回前台不重复响铃。
- 飞行模式下打开 App：首页、`/reader`、`/study/` 与 12 套自然声音可正常打开使用；访问 `/memo` 或 `/login` 时安全显示离线提示页。
- 明暗外观切换时状态栏与底部手势栏颜色及图标对比度同步变化。
- 书架文件导入（TXT/EPUB/PDF）、备份导出（`LanmaoFiles` 分块写入）、外部 QQ 链接与阅读器返回书架物理返回键工作正常。
