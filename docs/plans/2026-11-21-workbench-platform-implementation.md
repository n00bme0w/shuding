# 工作台与插件平台实施记录

日期：2026-11-21。对应[架构审计与设计](2026-11-20-workbench-architecture-refactor.md)，本轮完成可使用的双语命令面板、工作台贡献服务、隔离插件运行时、公开 SDK，以及可选的阅读进度插件。

## 已落地的使用流程

- Ctrl / ⌘ + I 或 F1 打开命令面板；侧栏也有入口。中文、英文、别名、顺序模糊和混合输入使用同一索引；不通过模型翻译。EPUB iframe 聚焦时 Ctrl / ⌘ + I 仍由窗口路由。
- 命令可打开书籍、最近阅读、笔记、标注、AI、设置、插件，操作专注、分屏、跳页、截图、OCR 和缩放；上下文不满足时显示原因。
- Quick Input 支持二次选择 / 输入与校验；主题选择有临时预览，取消恢复，不提前写入偏好。
- “管理插件”安装本地目录、启停、重载、打开目录、移除，并显示能力及错误。安装后的插件默认停用。新面板和设置通过注册进入工作台。
- 阅读进度以 `org.shuding.reading-progress` 插件交付，默认停用。启用后提供逐单元阅读地图、PDF 页角、书库摘要、进度、跳转未读和自动成就。停用撤销全部 UI、订阅及统计写入，不影响核心位置恢复。
- 可运行的无构建模板在 `examples/plugins/hello-workbench`；[开发指南](../plugins/README.md)对应实际 SDK。

## 实际模块边界

| 所有者 | 落点 | 本轮改变 |
| --- | --- | --- |
| 组合根 | `renderer/ui/App.tsx` | 只装配 WorkbenchProvider、Shell 与 ReaderWorkspace |
| 窗口工作台 | `workbench/service.ts`、`workbench/shell` | 拥有面板、设置、命令框、Quick Input、通知与命令注册；open 与 toggle 分离 |
| 命令与生命周期 | `platform/commands`、`platform/lifecycle` | 纯检索 / 上下文校验 / 注册回收，不依赖具体阅读功能 |
| 阅读适配 | `features/reader/session.ts`、`useReaderBridge.ts`、`epub/structure.ts` | 内容身份与打开会话分开；PDF 页、EPUB 稳定 CFI 单元、导航与可见事实；按订阅采样 |
| 具体渲染 | `features/reader/pdf`、`features/conversations` | PDF 页面、Markdown 和工具活动组件从旧 App 提取 |
| 主进程装配 / 路由 | `main/index.ts`、`main/ipc/workbench.ts` | 入口组装服务，路由统一验证注册身份、主 frame 和来源 |
| 文档服务 | `main/documents/service.ts` | 读文件、识别类型、指纹与最近文档保存 |
| 插件边界 | `extensions/main`、`extensions/renderer` | 主进程管理包、角色、能力、存储；渲染端将模型适配为原生贡献；每工作区重载可重新绑定 |
| 公开契约 | `packages/plugin-api` | 不依赖 Node / DOM / React / Electron / 应用实现的 API 类型 |
| 领域数据 | `db/connection.ts`、`schema.ts`、`repositories` | 同一数据库连接与原有事务，按领域拆分；旧 `store.ts` 保留兼容导出 |
| 外部执行 | `main/workspaces/grants.ts`、`infrastructure/processes/codex.ts` | 所属窗口目录授权、一次性任务范围、路径校验、执行与取消；AI 会话不再直接实现系统目录选择和 spawn |
| 语音资源 | `features/voice/session.ts`、`main/asr/session.ts` | 单活跃所属者租约，覆盖启动、按住录音、停止和最终转写；关闭窗口回收，防旧进程回调污染新实例 |
| 外观 | `renderer/appearance/store.ts` | 在原有主题系统上增加独立预览会话，继续使用已有保存与原生主题服务 |

可信工作区窗口与隐藏插件宿主分角色管理，主题广播、activate 和退出只以工作区窗口为依据；关闭最后一个工作区时先撤销插件，再等待已经接受的持久化。

插件运行在独立隔离会话的 Worker，没有工作台 preload、Node、DOM 或任意网络能力。SDK 不提供核心命令执行通道或文件 / 进程 API。界面是宿主渲染的结构化模型；支持本地插件，不等同于已经实现 Obsidian 的全部生态与任意自定义视图。详细能力、限额及生命周期见开发指南。

## 兼容性与尚未迁移的部分

- 核心 SQLite 历史迁移维持到 version 12，未重建或清空数据库。核心阅读位置、笔记、会话和主题格式保留。旧核心进度表保留但不重新启用，尚未导入插件数据。
- `ReaderWorkspace.tsx` 仍是较大的原生功能协调层：选区、笔记 / 对话草稿、截图、索引与浏览器音频捕获还有兼容路径，组件内仍有可信 `window.shuding` 调用。本轮迁移的是实际状态所有权与外部扩展边界，不能据此宣布全部遗留功能都已完全模块化。
- AI 已拆出设置、目录授权与执行，原有对话服务仍协调会话与工具。没有借此次平台化重写已工作的 AI 协议。
- Ctrl+I / F1 已统一接入工作台；原生阅读 / 语音的旧快捷键仍部分由既有 controller 处理，没有实现通用可配置键位 DSL。
- v1 尚无自定义 HTML 视图、任意 CSS、插件网络 / shell、选择菜单贡献、任意书页绘制、在线市场、自动更新或旧进度迁移。
- 搜索当前没有显示命中字符高亮，返回的规范化索引不可直接当作原文范围使用；未声称完成设计中的高亮验收。

## 验证入口

```bash
npm run typecheck
npm test
npm run build
# Linux 无显示器时在 xvfb-run -a 下顺序运行以下套件
npm run test:ui:workbench
npm run test:ui:app
npm run test:ui:tools
npm run test:ui:focus
npm run test:ui:position
npm run test:ui:epub
npm run test:ui:themes
npm run test:reader:native
npm run test:position:storage
npm run test:ocr
```

单元验证覆盖命令匹配 / 上下文 / 取消、面板生命周期、插件校验 / 私有存储 CAS / Worker 清理、逐页判定、语音归属、执行取消及依赖边界。原生集成使用生产 main / preload / renderer / Worker，验证双语输入、IME、主题预览取消、插件安装与卸载、权限拒绝、重载、持久化、自动成就、EPUB CFI 与 iframe 快捷键；同时保留既有 UI、阅读恢复、主题、OCR 回归。

2026-11-21 最终执行结果：

- 四个 TypeScript 检查入口及生产构建通过。
- 单元测试 78 / 78 通过。
- 上列 10 组 Electron 原生回归全部退出码为 0；工作台套件额外复跑，通过清理回调、真实示例安装 / 移除、成就手动重开及 640px 窄窗检查。
- 真实 OCR 识别通过中英文、25 个词框、SQLite 缓存复用、取消与重试、图像限制检查。
- 核对命令面板、阅读地图、成就和插件设置的最终渲染截图；截图等待动画与合成帧完成后采集。
- 历史 MIGRATIONS 声明与改造前快照逐字一致；专注、阅读位置与 OCR 服务的原有实现保持不变。`git diff --check` 通过。

本轮未调用真实付费 AI 服务、在用户目录运行 Codex 写入，或执行真实麦克风的长会话录音。语音和外部执行本轮验证的是归属、启动 / 停止 / 取消边界及原有 UI 回归，不将其描述成这些外部服务的端到端实测。
