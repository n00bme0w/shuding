# 书钉主题编写指南

在「设置 → 外观」切换主题，调色和修改效果会立即预览、自动保存。纸白、暖砂、夜航为普通配色；荧光和极光演示描边、光晕、磨砂、网格、流动色。任何一套都能改成纯色静态。

## 开始写主题

点击「新建主题」会生成并启用一个主题，打开所在文件夹。在编辑器中修改文件，保存后自动重载。点击「主题文件夹」可以管理全部本地主题。「导入主题」选择其他主题目录中的 `manifest.json`；应用会复制清单、CSS 及 CSS 引用的本地资源，不依赖原目录继续存在。同 ID 主题不会静默覆盖。

```text
themes/
  my-theme/
    manifest.json
    theme.css
    assets/
      texture.png
      reader.woff2
```

`themes` 位于 Electron 的用户数据目录下，按钮会打开实际路径；其旁的 `appearance.json` 保存所选主题、字体、PDF 纸张及每套主题的用户调整。两类文件都可直接编辑，修改后会自动读取。应用生成的配置不包含 API 密钥。

仓库里的 `examples/themes/afterglow/` 是完整示例，包含四种设置控件。可以直接导入。

## 最小清单

```json
{
  "schemaVersion": 1,
  "id": "my-theme",
  "name": "我的主题",
  "mode": "dark",
  "colors": {
    "accent": "#d4ff56",
    "accent-ink": "#1c2808",
    "accent-soft": "#303d1e"
  },
  "styles": "theme.css"
}
```

`styles` 可省略，只有 JSON 颜色表也能构成主题。`mode` 为 `light` 或 `dark`，缺省颜色从对应完整调色板继承，也决定原生表单控件的明暗。`id` 需要以小写字母开头，只包含小写字母、数字和连字符，长度不超过 64；内置 ID 不可复用。可选 `author`、`description`。

颜色支持普通 HEX、命名色、RGB、HSL、OKLCH 和 `color-mix()` 等 CSS 颜色。`colors` 填具体颜色；涉及 `var()` 的计算写在 CSS 中。荧光色也是普通颜色值，配合光晕形成荧光效果。

## 颜色变量

JSON 的键名不带 `--`；在 CSS 中加上 `--` 使用，例如 `var(--accent)`。

| 键名 | 作用 |
| --- | --- |
| `ink`、`muted`、`faint` | 主要、次要与弱化文字 |
| `line` | 分隔线、边框 |
| `panel`、`panel-alt` | 面板与次级表面 |
| `canvas`、`sidebar` | 阅读工作区、书库侧栏 |
| `accent`、`accent-soft`、`accent-ink` | 强调色、浅底、强调色按钮上的文字 |
| `accent-2`、`accent-3` | 流动色与极光的另外两种颜色 |
| `danger`、`danger-soft`、`danger-ink` | 危险操作及其背景和文字 |
| `success`、`success-soft` | 成功状态 |
| `warning`、`warning-soft` | 提示状态 |
| `quote` | 引文相关的强调 |
| `paper`、`reader-ink` | EPUB 纸张与文字 |
| `highlight` | 原文高亮和 EPUB 文本选区 |
| `shadow-color`、`overlay-color` | 阴影和模态遮罩的基色 |
| `selection-toolbar`、`selection-toolbar-ink` | 原文选区操作条及文字 |

选中色可以很亮；搭配合适的 `accent-ink`，避免浅色按钮上的文字消失。PDF 的原始图像和印刷颜色默认保留，可在「字体与阅读 → PDF 纸张」选择暖纸、夜间反色或跟随主题。这是显示滤镜，不修改 PDF 文件、截图来源、OCR 图像或高亮坐标。

## CSS 和布局

`theme.css` 可以调整应用任何元素，而不局限于调色板。

```css
.sidebar { border-right: 1px solid var(--accent); }
.conversation-tool-activity { border-radius: 12px; }
.brand-symbol { filter: drop-shadow(0 0 10px var(--accent-live)); }
```

清单的 `variables` 可以声明任意 CSS 自定义变量，包括 `--ui-font`、`--ui-size`、`--reader-font`、`--reader-size`、`--reader-line-height`、`--reader-max-width`、`--radius`。单位写在值中：

```json
{
  "variables": { "--reader-max-width": "860px", "--my-border-width": "2px" }
}
```

当前优先级由低到高：内置明暗调色板 → 主题 `colors` → 当前主题的用户调色；生成变量中的全局字体/圆角设置 → 主题 `variables` → 主题控件值 → 作者 CSS → 当前主题的用户 CSS（最后两项按正常 CSS 优先级）。若用 CSS 或主题控件强制覆盖同名变量，对应的全局滑块就不再具有最终优先级。

推荐：调色使用 `colors`；布局和主题专属默认值使用 `variables`；主题控件对应的变量不要在 CSS 中再次赋默认值，使用 `var(--my-variable, fallback)`，防止遮盖控件结果。

可定位的根属性：`data-theme`、`data-theme-mode`、`data-surface`、`data-canvas`、`data-accent-flow`、`data-theme-motion`、`data-pdf-tone`。应用选择器是当前版本的界面实现，后续结构变化可能需要更新主题；语义变量优先于深层 DOM 选择器。

## 荧光和动态色

```json
{
  "effects": {
    "surface": "neon",
    "canvas": "aurora",
    "accentFlow": "spectrum",
    "motion": "system",
    "intensity": 0.55,
    "speed": 40
  }
}
```

| 参数 | 可用值 |
| --- | --- |
| `surface` | `plain`、`glass`、`neon` |
| `canvas` | `plain`、`grid`、`aurora` |
| `accentFlow` | `static`、`spectrum` |
| `motion` | `system`、`off` |
| `intensity` | 0–1 |
| `speed` | 一个流动周期的秒数，12–120 |

`--accent` 保持稳定，用于普通文字和按钮的可读性；`--accent-live` 在开启流动色后，沿 `accent`、`accent-2`、`accent-3` 缓慢插值，可用于描边、图标和其他装饰。内置动态效果跟随系统的「减少动态效果」，也可单独关闭，不移动阅读文字。

自己的 CSS 动画也应同时尊重系统和关闭开关：

```css
@media (prefers-reduced-motion: reduce) {
  .my-animated-element { animation: none !important; }
}
:root[data-theme-motion="off"] .my-animated-element { animation: none !important; }
```

## 给主题添加设置项

`controls` 会自动生成「主题选项」，用户值按主题 ID 分别保存。支持颜色、范围、选择和开关，最多 32 项。设置项 ID 不重复、变量不重复，变量名以 `--` 开头。

```json
{
  "controls": [
    { "id": "glow", "label": "光晕半径", "type": "range", "variable": "--my-glow", "default": 12, "min": 0, "max": 32, "step": 1, "unit": "px" },
    { "id": "tint", "label": "光晕颜色", "type": "color", "variable": "--my-tint", "default": "#d4ff56" },
    { "id": "weight", "label": "字重", "type": "select", "variable": "--my-weight", "default": "500", "options": [{ "label": "常规", "value": "400" }, { "label": "适中", "value": "500" }] },
    { "id": "line", "label": "书名下划线", "type": "toggle", "variable": "--my-decoration", "default": false, "on": "underline", "off": "none" }
  ]
}
```

范围值的单位支持空、`px`、`em`、`rem`、`%`、`s`，范围 −10000 至 10000。选择项的值和开关的 `on` / `off` 是合法 CSS 值。作者修改类型、范围或选项后，旧的无效用户值自动回退到新默认值。

## 字体、本地资源与 EPUB

```css
@font-face {
  font-family: 'My Reader';
  src: url('assets/reader.woff2') format('woff2');
  font-display: swap;
}
:root { --reader-font: 'My Reader', serif; }
```

资源路径相对 CSS 文件，图片和字体需要位于该 CSS 所在目录或子目录，也必须位于主题目录内；符号链接不能绕过边界。不支持远程 URL、`@import`、绝对文件路径或脚本。直接写进设置的 CSS 片段不解析相对文件，请将资源放在主题的 CSS 文件中。`image()` / `image-set()` 的资源应直接声明，不能通过 `var()` / `attr()` 间接引用。

支持 PNG、JPEG、WebP、GIF、AVIF、自包含 SVG、WOFF/WOFF2、TTF/OTF；资源会转为内存内的 data URL，不暴露任意文件读取接口。单个资源不超过 4 MB，总量不超过 8 MB，CSS 不超过 256 KB，清单不超过 64 KB。SVG 不运行脚本、外部嵌入或外部链接。

EPUB 使用独立 iframe，主题的应用布局 CSS 不直接进入书籍。阅读器传入 `paper`、`reader-ink`、`reader-font`、`reader-size`、`reader-line-height`、`reader-max-width` 等阅读变量，以及主题 CSS 顶层的 `@font-face`。换色不重建书籍实例，修改字体时重排并保留 CFI 位置。

## 写错后的恢复

语法错误、资源丢失或不支持的配置会在外观设置中显示，当前运行保留上次有效主题，修复并保存后恢复重载。启动时无法加载的主题回退纸白，不把临时错误重新写回作者文件。配置保存采用临时文件加重命名。

「重置当前主题」清除当前主题的用户调色、效果、控件和用户 CSS，不删除作者文件或其他主题配置。「恢复默认外观」恢复纸白和默认全局设置。

若 CSS 把设置入口也隐藏了，使用 **Ctrl / ⌘ + Alt + Shift + T**。这是主进程处理的快捷键，界面被隐藏后仍可恢复默认外观。
