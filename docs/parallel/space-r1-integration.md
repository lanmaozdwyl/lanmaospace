# 蓝昴空间网站第一轮集成记录

范围为本地候选。固定起点 `756fda7ee7dcb98451411f104e355736e2942a8b`。下表按第一父链顺序列出可单独导出的恢复点。

| 窗口 | 交付 | 双亲合并 | 干净归档专项 |
| --- | --- | --- | --- |
| D | `8ade68bed43d4b0c56848d8644fd16cfb4b71840` | `1efb042ad4d0f0efed53e14217f352dcc08ec0e0` | 源码及基线各六图，缺页、阻断按钮、复用目录均拒绝 |
| A | `259262cfa4738f7e6b134aed64a7ae16bddb6c2c` | `b3c7ea1c9932f28ea2590404bbd3fda4d7b017f1` | 21 项和 30 组主题优先级 |
| B | `ad780ff3eed37d1ff12c8a303b6171796f3f0cd5` | `3d2ab6d511a3ec37e2dcade779ddff16d5edf5be` | 27 项和两个弹窗回退样式，覆盖保存、取消、Esc |
| C | `9fcbb39058fd4433fc7bca817223e4cc1b26f914` | `97c76da0bc12faf087c3ba79613d9056037dec79` | 104 项、259308 组函数对照及 30753 组正常长卷页脚对照 |

## 接线和影响

- `ae115fa07fb11e73284715a18cc407c25c7d815a` 接入阅读器两份样式、进度模块预加载以及默认测试清单。`146913f0e3394769061e329e41981532ce260f17` 增加浏览器真实回读和模块缺失用例。
- [基础变量](../ui/foundations.md)为后续页面提供接口。现阶段只有阅读器载入新样式。[组件](../ui/components.md)适配试读和创建复习卡，保留原生表单、快捷键、文案及存储。在三档视口和四套阅读配色交叉测试保存及学习页读回。
- 阅读器仍为经典脚本。进度函数在启动时并行加载，复用于推荐、网格、书签及页脚。PDF 只按页码计算。长卷缺失章节节点且比例超界时，旧页脚独立算法可能超出章节，现与其他调用方一样限制在本章范围。旧函数对部分非数字字符串仍可能产生 NaN。未更改数据模型或自动修复旧数据。
- 在合成账号下用原版导出版本 2 备份，在候选恢复、刷新、再导出，经过原版恢复。复查章节、划线及附注、书签、阅读位置、复习卡和学习笔记。合并时可能补出没有书签的空数组。无需数据迁移。
- 旧 GitHub 第一轮的环境改造及待提交文件独立保留。当前分支的流程、版本、导航、访问策略和数据库未改动。

## 本地复验

在全新归档根目录运行。先准备 [README 所列工具](../../README.md) 和外置 PGlite。浏览器指南见[三页亮色首屏检查](../ui/visual-checks.md)。以下命令使用新输出目录，Android 同步会重建其目标。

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

构建内含默认检查，成功后会拒绝再次覆盖已有 dist。候选预检为 529 项默认测试、336 项隔离 SQL、126 个 Android 网页文件。Playwright 使用 Chromium 151。单独的成员页命令行渲染在基线和候选均遇到 Chromium 151 返回空内容，改用系统 Chrome 159 的隔离用户目录后通过。未降低断言。六图与交互分开执行，逐图复核，勿仅看进程退出码。

## 发布前复核与回退

1. 保留当前正式版本。获准发版后核对网页版本清单、HTML 中 reader.js 的脚本与 preload、reader.css、两份 lib/ui 样式、新模块的 import 和 modulepreload、lib/core/navigation-assets.mjs 的预取 URL，检查旧缓存升级和弱网首次加载。不要把读者数据加入 Service Worker 缓存。
2. 先用隔离账号在手机复核键盘、系统日期控件和底部安全区，另验原生 WebView、文件选择及返回。远端工作流、正式站和 APK 均未验收。
3. 如需回看任一阶段，按表中完整提交号导出新副本。仅撤回弹窗时，另作提交移除 reader.html 两条样式引用并同步调整新增的弹窗测试。仅撤回计算模块时，先移除相应预加载与模块缺失用例，再在恢复分支对 C 的双亲提交执行 `git revert -m 1`。全量回退可从固定起点另建恢复分支重新验证。保留所有树与历史，不删除本机书籍或覆盖备份。
