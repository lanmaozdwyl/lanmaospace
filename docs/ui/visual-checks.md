# 三页亮色首屏检查

在仓库根目录运行。准备 Node.js、Python 3、外部 Playwright（1.48 及以上）和近期 Chrome。可用 `PLAYWRIGHT_MODULE` 指向 Playwright 入口文件、`CHROME_BIN` 和 `PYTHON` 指向可执行文件。未设置时使用可导入的 `playwright`、其 Chromium 和 `python3`。

```sh
node --check scripts/verify-space-visual.mjs
run=$(mktemp -d)
node scripts/verify-space-visual.mjs . "$run/screens"
```

第一个参数可换成已有的 `dist`。两个参数都用本机路径，输出目录必须位于站点和仓库外且尚未存在。每次重跑都换新目录。

脚本仅在 `127.0.0.1` 提供本机文件，拦截外网请求。每个场景都使用独立浏览器上下文和合成账号，禁用 Service Worker。等待页面、关键内容与字体就绪，关闭截图动画，先截首屏再触摸或点击。

| 页面 | 两种亮色视口都要通过的检查 |
| --- | --- |
| 首页 `/` | “开始试读”可见、链接指向试读、点按命中 |
| 书架 `/reader.html` | 至少一张带书名的书卡在首屏可见、点按命中 |
| 学习空间 `/study/` | 计时按钮可见，点击“开始”后显示“暂停” |

首页和书架在确认命中时拦下点击，避免进入正文。手机为 390 × 844 触屏，桌面为 1440 × 900，像素比均为 1。出现意外跳转、未处理页面异常、文档横向溢出或任一检查未完成时，命令非零退出。

成功时输出六张 PNG 和 `results.json`，汇总为 `ok: true`、`passed: 6`。按相同文件名人工核对两次截图。浏览器时区为 `Asia/Shanghai`，日期、问候语与每日内容可能变化，尽量使用相同的浏览器版本和字体。
