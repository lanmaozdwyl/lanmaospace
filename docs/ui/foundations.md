# 蓝昴空间 · 界面基础规范

[变量表源文件](../../lib/ui/tokens.css)只在根元素上声明界面变量。站点浅色沿用[湖畔插画](../../images/lanmao-lake.svg)所在区域的墨蓝与主按钮蓝，深色改用浅蓝配深墨色文字。[猫与书页图标](../../images/lanmao-icons.svg)随文字取色。四张纸沿用阅读器底色，辅助文字采用书架上对比度更高的颜色。

**优先级从高到低**为 `html[data-reader-theme]` 的 `parchment`、`green`、`white` 或 `dark`，站点 `html[data-theme]` 的 `light` 或 `dark`，最后是系统偏好（默认浅色）。[站点主题模块](../../lib/theme.mjs)同步根元素和正文，阅读选项按钮上的 `data-theme` 不参与切换。保留 `lanmao_theme`、`lanmao_reader_settings_v1` 和现有 `--r-*`。书籍正文的字体、行距与分页仍由阅读器管理。

## 配色

| 变量 | 用途 | 站点浅色 | 站点深色 | 羊皮纸 | 护眼绿 | 纯白书页 | 极夜黑 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `--lm-bg` | 页面背景 | `#f3f8fe` | `#101b2a` | `#f7f1e5` | `#edf5ee` | `#ffffff` | `#141416` |
| `--lm-surface` | 面板与输入底色 | `#ffffff` | `#192737` | `#fffaf0` | `#f8fcf8` | `#f5f5f7` | `#222226` |
| `--lm-text` | 界面正文 | `#152d4c` | `#f5faff` | `#2c2720` | `#213326` | `#1d1d1f` | `#e4e4e8` |
| `--lm-muted` | 辅助说明 | `#385573` | `#b6cde2` | `#6b5c50` | `#516858` | `#616168` | `#b2b2bc` |
| `--lm-border` | 控件边界 | `#77889b` | `#71869e` | `#92826d` | `#788b7b` | `#81818a` | `#7c808e` |
| `--lm-primary` | 主操作填充 | `#0669d6` | `#a6d5ff` | `#0669d6` | `#0669d6` | `#0669d6` | `#a6d5ff` |
| `--lm-on-primary` | 主操作文字 | `#ffffff` | `#101921` | `#ffffff` | `#ffffff` | `#ffffff` | `#101921` |
| `--lm-focus` | 键盘焦点 | `#102139` | `#3876b0` | `#102139` | `#102139` | `#102139` | `#3876b0` |

## 字体与尺寸

| 变量 | 取值与用途 |
| --- | --- |
| `--lm-font` | 界面字体依次为 `-apple-system`、`BlinkMacSystemFont`、`"PingFang SC"`、`"Hiragino Sans GB"`、`"Microsoft YaHei"`、`system-ui`、`sans-serif` |
| `--lm-text-size`、`--lm-line-height` | 界面正文用 `1rem` 和无单位的 `1.6`，行高随字号缩放 |
| `--lm-space-1`、`--lm-space-2`、`--lm-space-3`、`--lm-space-4` | 依次用 `4px`、`8px`、`12px`、`16px`，从紧邻的文字与图标到面板内边距 |
| `--lm-radius-control`、`--lm-radius-panel` | 控件用 `12px`，面板用 `20px` |
| `--lm-shadow` | 浮层用 `0 10px 28px -8px rgba(17, 43, 73, 0.20)`，站点深色与极夜黑用 `0 10px 28px -8px rgba(0, 0, 0, 0.48)` |

## 用法与验收

按原有样式、`tokens.css`、组件样式的顺序加载。引用变量时保留回退值。主操作至少 44 × 44 CSS 像素，允许长中文换行。给外焦点环预留 6px，避免被相邻元素或滚动容器遮挡。在减少动态效果模式下，焦点仍需立即可见。

```css
.example-action {
    font: var(--lm-text-size, 1rem)/var(--lm-line-height, 1.6) var(--lm-font, sans-serif);
    background: var(--lm-primary, #0669d6);
    color: var(--lm-on-primary, #ffffff);
    min-width: 44px;
    min-height: 44px;
    overflow-wrap: anywhere;
}
.example-action:focus-visible {
    outline: 3px solid var(--lm-focus, #102139);
    outline-offset: 3px;
}
```

[专项测试](../../tests/ui-tokens.test.mjs)按 WCAG 的 sRGB 相对亮度计算 `(较亮值 + 0.05) / (较暗值 + 0.05)`，以未舍入值判断。下表列出各项检查在六套配色中的最低值。

| 检查组合 | 最低要求 | 最低实测 |
| --- | --- | --- |
| 正文、辅助文字、主色文字分别对背景和面板 | 4.5:1 | 正文 12.07:1，辅助 5.44:1，主色 4.67:1 |
| 按钮文字对主操作填充 | 4.5:1 | 5.25:1 |
| 焦点对背景和面板，另查焦点紧贴主操作填充 | 3:1 | 背景与面板 3.16:1，填充 3.08:1 |
| 控件边界对背景和面板 | 3:1 | 3.27:1 |

运行 `node --test tests/ui-tokens.test.mjs` 后，在浏览器中交叉切换系统、手动主题和阅读纸张，检查计算样式并用 Tab 逐项确认焦点。若叠加透明度、图片或渐变，需按实际合成背景重新测量。

## 接入范围与复用

第一轮在 `reader.html` 率先接入 [基础组件](components.md) 与主题变量；第二轮扩展至 `index.html`（`home-start.css`）、`study/index.html`（`study-focus.css`）和 `login.html`（`login-start.css`）；第三轮继续覆盖登录后子页 `account.html`（`account-start.css`）、`profile.html`（`profile-start.css`）和 `space.html`（`space-start.css`）；第四轮收官接入 `memo.html`（`memo-start.css`）、`tools/index.html`（`tools-start.css`）与兜底页 `404.html`、`offline.html`（`fallback-start.css`），全站 11 个运行 HTML 页面均在原有页面样式之后加载，局部覆盖严格限定在各自页面作用域内并统一附带 `?v=` 缓存参数。

修改变量后先跑默认测试，再按[首屏检查](visual-checks.md)、[第三轮门禁](r3-visual-gate.md)、[全站发布门禁](release-visual-gate.md)与完整浏览器回归复核各页面首屏与未改区块。试读和复习表单需另测纸张与系统配色相反的情况，尤其是按钮文字、日期和焦点，并使用真实表单打开并保存，避免只看静态色板。
