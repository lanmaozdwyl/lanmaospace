# 阅读器基础组件

在页面现有样式之后，依次加载 `lib/ui/tokens.css` 和 [`lib/ui/components.css`](../../lib/ui/components.css)（含统一 `?v=` 版本参数）。组件按类启用。未载入主题变量时，可单独加载后者预览，颜色优先沿用阅读纸张、正文和局部回退色。当前全站 11 个运行 HTML 页面（`reader.html`、`index.html`、`study/index.html`、`login.html`、`account.html`、`profile.html`、`space.html`、`memo.html`、`tools/index.html`、`404.html` 与 `offline.html`）均已载入上述基础样式，其中 `login.html` 的登录/注册容器、输入框与主提交按钮直接复用 `.lm-card`、`.lm-field` 与 `.lm-btn.lm-btn--primary`，其余页面配合各自的局部作用域样式（`shelf-start.css`、`home-start.css`、`study-focus.css`、`login-start.css`、`account-start.css`、`profile-start.css`、`space-start.css`、`memo-start.css`、`tools-start.css` 与 `fallback-start.css`）实现明暗双色适配。

## 最小用法

下面的卡片打开原生弹窗，确认和取消只返回选择结果。把事件绑定放在已有页面脚本中。

```html
<article class="lm-card" style="display: grid; gap: var(--lm-space-3, .75rem)">
    <h2>阅读练习</h2>
    <button type="button" class="lm-btn" id="choose" aria-haspopup="dialog">选择日期</button>
</article>

<dialog class="lm-dialog" id="schedule" aria-labelledby="schedule-title">
    <form method="dialog" style="display: grid; gap: var(--lm-space-3, .75rem)">
        <h2 id="schedule-title">安排练习</h2>
        <label>练习日期
            <input class="lm-field" type="date" name="day" required>
        </label>
        <div style="display: flex; flex-wrap: wrap; gap: var(--lm-space-3, .75rem)">
            <button class="lm-btn lm-btn--primary" value="confirm">确认</button>
            <button class="lm-btn" value="cancel" formnovalidate>取消</button>
        </div>
    </form>
</dialog>
```

```js
const schedule = document.getElementById('schedule');
document.getElementById('choose').addEventListener('click', () => schedule.showModal());
```

| 类名 | 使用约定 |
| --- | --- |
| `.lm-btn` | 用于原生按钮。主要操作加 `.lm-btn--primary`，次要操作保留描边。不可操作时设置 `disabled`，表单内的普通按钮写明 `type="button"`。 |
| `.lm-field` | 直接加在文本输入、日期、`textarea` 或 `select` 上，配可见 `label`。保留原生选择、校验和分段日期编辑。 |
| `.lm-card` | 用在内容容器上，提供面板配色、边框、内边距、圆角和阴影。内容间距与排版由使用方安排。 |
| `.lm-dialog` | 用在有可访问名称的原生 `dialog` 上。用 `showModal()` 打开，保留 Esc 和表单关闭行为。 |

按钮和输入控件的最小目标为 44 × 44 CSS 像素。为外置焦点线至少预留 4 像素，两个按钮之间建议留出 `var(--lm-space-3, .75rem)`。输入焦点线位于控件内，局部覆盖主样式的蓝色边框和光晕。减少动态效果时关闭输入过渡。

## 阅读器现有弹窗

仅 `body.reader-body dialog.review-editor` 复用上述视觉规则，无需给旧页面加类。

- [试读一段](../../reader.js)的第一个直属按钮是「划下这段，出一道题」。第二个按钮继续阅读。视口宽度小于 360 像素时两者纵排，顺序与 Tab 一致。
- [以后再考我](../../lib/review-cards.mjs)以表单的提交按钮为主操作。练习提示紧跟选择器，保留问题框自动聚焦、原生日期和状态消息。保存和取消仍由原表单处理。
- 阅读器从 `html[data-reader-theme]` 和现有 `color-scheme` 取得明暗，覆盖羊皮纸、护眼绿、纯白和深色。引文使用阅读衬线字体与纸张强调色，过长可滚动。面板依据 `--ui-height` 等可见视口变量和安全区定位，短屏可滚动到操作区。
- 接入后用 360 × 665 羊皮纸和 390 × 844 深色核对焦点、日期及主次按钮。再缩短视口，检查长引文和长问题，分别用保存、取消和 Esc 返回阅读。学习页同名弹窗与阅读器的其他弹窗保持原样。
