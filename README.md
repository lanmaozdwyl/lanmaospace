# Lanmao Space 🐱

蓝昴的阅读与专注空间。

- **网站**：https://lanmaospace-app.pages.dev/
- **开发交接**：[HANDOFF.md](HANDOFF.md)（换电脑或交给其他 agent 前先读）

## 功能

当前首页聚焦阅读器、自然声音和专注钟，保留留言板；成员空间、店主备忘录、头像与账号安全从“我的”进入。商店、音乐影视、工具导航/工具站、阅读书单、友情链接已按店主要求暂时隐藏入口和首页区块，原页面及数据保留，商品价格和 QQ 人工接单方式未修改。私人备忘录详见 [MEMO-GUIDE.md](MEMO-GUIDE.md)。

手机底栏可以切换首页、阅读和专注。首页顶栏可打开计时器或全站搜索，收起计时器不影响计时。进入书架后，点“全部书籍”旁的“导入书籍”可选择本机 TXT、Markdown 和 PDF 文件。书架搜索框和阅读面板跟随阅读器配色。Android 安装与维护见 [ANDROID-GUIDE.md](ANDROID-GUIDE.md)，当前任务见 [TASKS.md](TASKS.md)。

在浏览器里，重复点当前底栏入口会回到页首，计时和未提交的表单仍保留在原页。首次切换页面遇到网络问题时，可点“重新加载”重试同一目标。开始专注或有到期复习卡时，首页也会保留书架或继续阅读入口。

超过 100 章的书或超过 100 页的 PDF，打开目录会先显示当前位置所在的一组。用目录顶部的下拉框切换范围，每组最多 100 项。设备报告的内存较小或无法启动 WebGL 2 时，PDF 会自动切换到普通单页模式，仍可滑动翻页和缩放。

## 迁移书架

在原设备的书架打开「存储与备份」，导出学习备份并确认文件已保存。在新设备登录自己的账号后导入，核对书籍、书签、划线和学习记录，再清理旧数据。备份文件未加密，请妥善保管。若书架显示「部分内容未恢复」，请保留原文件。音量键和翻页音沿用当前设备的设置。

浏览器显示「已发起下载」后，请在下载列表中确认文件已保存。安卓 App 会等系统写完文件再提示成功。每个文件最多 64 MiB，超限时按书分卷。请保存同一批次的所有卷，恢复时从第 1 卷开始逐卷导入。学习记录在第 1 卷，后续卷只含书籍。

单本书编码后仍超限时，App 会列出书名并询问是否跳过这些正文。确认后文件名会带有 `partial`，请另外保留原书。取消分卷保存后，请保留原设备数据，重新导出整套备份。

## 本地运行

网站使用原生 HTML、CSS 和 JavaScript。本地预览无需 npm 安装或构建。发布前由 GitHub Actions 执行 `node scripts/build.mjs`，先做语法检查与测试，再打包到 `dist`。

```powershell
git clone https://github.com/lanmaozdwyl/lanmaospace.git
cd lanmaospace
python -m http.server 8766 --bind 127.0.0.1
```

访问 http://127.0.0.1:8766/ ，停止预览按 Ctrl+C。

### 阅读器界面与本地验证

试读和创建复习卡弹窗跟随阅读器的四种配色。界面开发请参阅[配色与尺寸](docs/ui/foundations.md)、[基础组件](docs/ui/components.md)、[第一轮集成记录](docs/parallel/space-r1-integration.md)、[第二轮集成记录](docs/parallel/space-r2-integration.md)、[第三轮集成记录](docs/parallel/space-r3-integration.md)与[第四轮集成记录](docs/parallel/space-r4-integration.md)。全站 11 个运行页面（首页、书架、学习空间、登录页、账号安全、头像设置、成员空间、备忘录、工具箱、404 与离线页）均已按页面隔离接入主题变量和局部样式，并配备[全站发布门禁](docs/ui/release-visual-gate.md)；进度算法位于 `lib/reader-progress.mjs`，书架、书签和正文共享。

建议使用 Node.js 24、Python 3 和 JDK 17 或更高版本，设置 `JAVA_HOME` 并确认 javac 可运行。网页默认测试已经包含主题检查。隔离数据库另用 `node tests/permissions.test.mjs`，可设置 `PGLITE_MODULE` 指向外置 PGlite 的模块 URL。无需生产配置。

### 浏览器回归测试

在干净的检出目录运行 `node scripts/build.mjs`，然后用 `node scripts/verify-browser.mjs` 验证构建好的 `dist/`。也可传入其他构建目录。测试可使用外部安装的 Playwright、Chrome 与 Python，分别把 `PLAYWRIGHT_MODULE`、`CHROME_BIN`、`PYTHON` 设为对应的入口文件或可执行文件路径。在已能直接导入 Playwright 且已安装其 Chromium 和 Python 的环境下可省略。无需给网站添加运行依赖。

运行 `node --test tests/space.test.mjs` 时，指定 `LANMAO_CHROME_BIN` 可强制执行成员页的浏览器测试，路径错误会报告失败。没有显式指定时，尝试可用的 `CHROME_BIN` 或系统浏览器，找不到时单独报告跳过。

测试在本机回环地址启动临时服务器，使用合成账号和隔离浏览器检查计时器、切书、成员主页、备份及故障重试，并拦截外网访问。真实服务另用 `node scripts/verify-live.mjs` 验收。需要查看跳转耗时，可在顶层页面控制台执行 `window.__lanmaoShellApi?.getNavigationSummary()`。数据为本页最近 40 次有效切换到目标框架加载并获得绘制机会的时间，分首次加载和复用，不代表网络延迟或所有异步内容加载完成。

三页首屏另用[六图检查](docs/ui/visual-checks.md)。在已构建的目录运行 `node scripts/verify-space-visual.mjs dist "$evidence/screens"`，其中 `evidence` 先用 `mktemp -d` 创建。核对六个场景、图片与 JSON。完整浏览器回归另含试读、保存复习卡、学习页读回及进度模块缺失时的可见提示。

## 部署

正式站为 [Lanmao Space](https://lanmaospace-app.pages.dev/)。推送 GitHub `main` 后，`Website checks` 工作流运行测试，再由 `deploy-pages` 将 `dist` 发布到 Cloudflare Pages 项目 `lanmaospace-app`，最后运行 `verify-live`。本地可通过 `node scripts/verify-live.mjs` 核验正式站资源。

验收会先查看正式站版本文件，再对照发布清单检查页面和资源。若输出 `NOT_READY`，请对照本次提交和 Cloudflare Pages 的部署记录。若输出 `INCONCLUSIVE`，表示请求未能确认，待网络恢复再验证。GitHub 上的测试通过、Cloudflare 构建完成和正式站版本匹配需要分别确认。

## 当前边界

商店为人工接单，未接在线支付或自动发货；价格为人工维护。留言通过 Supabase 保存，审核后公开显示；联系方式受数据库列权限保护。具体维护说明及已知待完善项见 [HANDOFF.md](HANDOFF.md)。

## 换网址或设备后恢复书架

本机书架按账号、浏览器和网址分别保存。请在原浏览器打开旧网址的阅读页，点击「导出学习备份」。在新网址的阅读页登录同一账号，点击「恢复书架备份」，选择下载的 JSON。先核对书籍、阅读进度、划线和学习资料，再考虑清理旧站数据。备份含个人阅读资料，请妥善保管。若备份提示学习记录异常，正常内容仍可恢复。异常原文会单独留在 JSON 文件的 `learningRecovery` 中，请保留原文件供人工核对。备忘录和云端曲库使用各自的存储方式。

## 自然伴读声音（2026-11-03）

首页提供溪流、小雨、中雨、大雨、慢敲木鱼、寺院远钟、海浪、林间鸟鸣与风声。自然声为开放实录，木鱼为自制柔和合成音；三档雨由同一实录分段处理。点击后才加载，支持淡入淡出、定时和专注钟联动。来源与离线制作方法见 [AUDIO-SOURCES.md](AUDIO-SOURCES.md)。

阅读器耳机按钮也已接入同一套 12 种声音（reader-audio.js），支持底部面板选择、音量、暂停及原作者署名；面板打开不自动播放。reader.js 旧合成雨声已移除，保留原阅读器其他功能。
