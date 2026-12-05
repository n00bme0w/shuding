# 书钉插件 API v1

本指南对应已经实现的本地插件平台。公开契约以 [`packages/plugin-api/index.ts`](../../packages/plugin-api/index.ts) 为准，完整可运行示例是 [`hello-workbench`](../../examples/plugins/hello-workbench/)，实际业务示例是 [`reading-progress`](../../plugins/reading-progress/)。

## 使用与开发

1. 按 Ctrl / ⌘ + I，输入 `plugins` / `extensions` /“插件”，选择“管理插件”。
2. 点击“安装本地插件”，用系统目录选择器选择包含 `manifest.json` 的目录。安装后默认停用，卡片列出其声明的能力。
3. 启用后，命令进入命令面板，面板与设置页进入工作台。运行失败时卡片显示错误。
4. 安装会复制目录；点击“打开目录”修改已安装版本，再点击“重新加载”。也可以通过 `reload plugin` 命令选择要重载的插件。
5. 停用会撤销能力、命令、面板、弹层、设置、阅读订阅及宿主进程。移除会删除安装目录，保留私有数据；内置插件只能停用。

插件文件位于 Electron `userData/extensions/installed/<plugin-id>/`，私有数据位于 `userData/extensions/data/<plugin-id>/`，启用状态保存在 `userData/extensions/enabled.json`。命令 `Open Plugins Folder` 打开安装目录。没有在线市场、自动更新或安装脚本。

## 最小插件

`manifest.json`：

```json
{
  "apiVersion": 1,
  "id": "org.example.hello",
  "name": "Hello",
  "version": "1.0.0",
  "main": "main.js",
  "capabilities": ["commands", "ui"]
}
```

`main.js`：

```js
export function activate(ctx) {
  ctx.commands.register({
    id: ctx.manifest.id + '.hello',
    titles: { 'zh-CN': '打个招呼', en: 'Say Hello' },
    aliases: ['hello', '问好']
  }, () => ctx.ui.notify('你好，书钉'));
}
```

入口为本地 ES module，导出 `activate(ctx)`，可以是 async；启动注册完成后才进入“运行中”。只允许自身安装目录内的 `.js` / `.mjs` 模块，不加载 npm 的 Node 运行时。需要依赖时先用自己的构建工具打包成浏览器 Worker 可用的代码。清单中改 ID 或能力需要重新安装，普通代码改动可直接重载。

SDK 当前是仓库内的类型包，尚未发布到 npm。TypeScript 开发可将本仓库 `packages/plugin-api` 作为本地开发依赖，使用 `import type { PluginContext } from '@shuding/plugin-api'`；最终产物无需运行时导入 SDK。

## 能力与接口

| capability | API | 语义 |
| --- | --- | --- |
| `commands` | `commands.register(definition, handler)` | 命令 ID 必须以完整插件 ID + `.` 开头；返回 disposable |
| `storage` | `storage.get / set / update` | JSON 私有存储；未设置返回 null；update 通过 CAS 重试保护多窗口写入 |
| `reader.observe` | `reader.getSession / getStructure / observe` | 当前阅读会话、稳定阅读单元和受控可见范围，不含书籍全文 |
| `reader.navigate` | `reader.navigate({ sessionId, unit })` | 导航到当前会话中的 0 基阅读单元；拒绝失效会话 |
| `ui` | `ui.set / remove / openPanel / openSettings / notify` | 宿主渲染结构化界面；只能引用本插件命令、面板和设置 |
| `settings` | `settings.register(definition, onChange?) / get` | 原生 boolean / number / string / select 控件；自动校验、持久化和变更回调 |

权限在主进程根据连接绑定的真实插件身份校验，参数中的插件 ID 不能改变身份。`ui.openSettings` 同时需要已成功注册自己的设置页，因此通常还需声明 `settings`。

命令必须提供中文与英文标题；搜索同时匹配两种标题、别名和 ID，支持大小写 / 全半角归一化、顺序模糊与混合 token，无需网络或模型翻译。`enablement` 可设为 `document` 或 `pdf`；未满足时候选仍显示不可用原因。第二个 handler 参数是触发时捕获的 `{ bookId?, sessionId?, kind? }`，仅向有 `reader.observe` 的插件提供阅读上下文。经过 await 再操作书籍时，应重新确认会话；导航服务也会校验 `sessionId`。

`storage.update(key, reducer)` 的 reducer 必须是同步纯函数，可能重试，不能在其中发通知或累加外部副作用。单个插件的数据独立于核心 SQLite；SDK 不暴露数据库、用户路径、API Key 或其他插件存储。

## 阅读会话与观察

`bookId` 是内容指纹；同一内容改路径后身份不变。`sessionId` 只代表这次打开，不能拿旧会话导航新打开的同一本书。`unit` / `index` 从 0 开始，显示标签使用 `ReaderUnit.label`。

- PDF 的一个单元对应一页；`strategy` 为当前页单元策略。
- EPUB 按正文的稳定 CFI 范围分段，保留无正文的封面，跳过 spine 中的非线性章节；窗口缩放不重新编号。单元不是屏幕页码。
- `getStructure()` 按需生成结构；未启用观察的插件不会引发定时采样。
- `observe()` 在有订阅时约每秒发布快照。`regions` 是单元内归一化矩形，包含 `viewId`、字符数与数据依据 `basis`；同一单元可能出现在多个分栏。
- 非前台、最小化、遮罩交互或不可见状态不能当作阅读时间；`active` 与 `idleMs` 是活动事实，**不能证明用户已经理解内容**。进度策略属于插件。
- 用 `sessionId` 丢弃迟到结果，观察空会话时清理临时状态。`observe()` 返回 disposable，主动释放可立即停止无用观察。

## 原生 UI 贡献

`ui.set({ id, slot, title, ... })` 以插件内的短 ID 创建或更新；重复 ID 覆盖模型。返回 disposable，`ui.remove(id)` 主动移除。同一模型会去重，关闭弹层后仍可主动重新展示。

| slot | 用途 |
| --- | --- |
| `panel` | 工作台侧面板；`ui.openPanel(id)` 打开 |
| `reader.footer` | 阅读器底部的文字、进度与操作 |
| `reader.page.corner` | PDF 页角装饰；设置 `bookId` 和 `unit` |
| `library.book.meta` | 指定 `bookId` 的书库指标 |
| `modal` | 可关闭弹层；`achievement: true` 使用成就样式 |

`nodes` 支持 `text`、`progress`、`actions`、虚拟化 `grid`。书库和页角仅接受文字 / 进度装饰，避免嵌套交互破坏原生书籍按钮或选区。进度值为 0–1。设置页和面板的完整工作台 ID 由宿主添加插件命名空间，SDK 方法仍传自己的短 ID。

界面复用应用主题、字号和减少动态效果设置。v1 不注入任意 HTML / CSS / React，不提供自定义 WebView、选区菜单、任意书页绘制、公共命令执行、网络、文件、进程或 AI 工具 API。后续增加能力需要单独的契约与权限设计。

## 生命周期、隔离和限制

每个启用的插件在每个工作区有独立运行实例，运行于独立 Electron 隔离会话中的 Worker。插件代码没有 DOM、Node、Electron 或工作台 preload，网络请求和远程 import 受 CSP / 请求过滤限制，窗口和系统权限默认拒绝。这是应用内的 Electron / Chromium 隔离边界，不应描述成能防御所有运行时漏洞的独立 OS 安全容器。

插件停用时先撤销权限和宿主资源，再发送清理通知，最多等待 150 ms 后强制结束宿主。`ctx.onDispose(fn)` 或 `activate` 返回的清理函数用于**同步、本地、尽力执行**的清理。异步持久化必须在正常活动期间完成；停用后不能通过钩子继续写入宿主。宿主已经接受的存储写入会在停用返回和应用退出前排空。

当前限额：包最多 400 个文件 / 20 MB / 8 层目录，无符号链接；单个 JS 资源不超过 2 MB；单条消息按序列化长度限 2,000,000 字符；每插件总 UI 模型限 4,000,000 字符，命令最多 100 个、贡献最多 200 个、设置页最多 10 页，每页 40 项；私有存储总量 20 MB；命令 / API 调用超时 30 秒，启动超时 15 秒。长书应控制一次发送的数据量；网格虽虚拟化，仍受模型消息大小约束。

## 可选阅读进度插件

内置“阅读进度”默认停用。在插件设置启用后，输入 `progress` /“阅读地图”，查看逐页状态和进度；`unread` 跳到未读单元，`achievement` 查看已取得的成就。

策略要求持续可见、足够的覆盖范围和阅读时间；后台、长时间无操作、快速跳页不会补记前面所有页面。PDF 显示页角标记，EPUB 使用稳定阅读单元。全部单元完成后自动展示成就，已庆祝状态持久化，避免重复自动弹出。它是启发式阅读记录，不是眼动或理解检测。可在插件设置关闭页角标记或自动成就；旧核心进度表未迁移，核心阅读位置恢复独立保留。
