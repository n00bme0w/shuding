# 当前架构审计与命令 / 插件平台重构设计

日期：2026-11-20。实施更新：2026-11-21，命令面板与插件平台已完成首轮落地；仍保留增量迁移项，详见[实施记录](2026-11-21-workbench-platform-implementation.md)。

本文保留迁移前的架构审计与目标设计，补充并修订《插件平台与 Ctrl+I 命令面板设计》。实施版将阅读进度作为使用公共 SDK 的可选插件交付，默认停用；没有重新启用核心进度功能。以下审计数据均为迁移前基线，不代表当前代码状态。

## 1. 本次明确的产品要求

1. Ctrl+I 命令检索必须将中文名称、英文名称、英文别名作为同等有效的输入，不能要求先切到中文输入法。
2. 当前功能向新架构渐进迁移，保留阅读、笔记、AI、语音、主题、OCR、全屏和位置恢复。
3. 插件新增面板、菜单、装饰或命令时不需要修改 App.tsx 的功能分支。
4. 进度判定、记录、地图及成就是插件业务；核心只提供通用阅读器事实和工作区能力。
5. 先完成缺陷分析和新架构设计；2026-11-21 获准实施后，按纵向功能闭环逐步迁移。目标接口和实际开放的 v1 API 仍须分别记录。

## 2. 迁移前的静态审计基线

通过 TypeScript AST 检查 App 函数与主进程路由，得到下列当前快照：

| 项目 | 当前结果 |
| --- | --- |
| renderer/ui/App.tsx | 3879 行 |
| App 内 useState / useRef / useEffect | 71 / 53 / 42 处 |
| App 内函数声明 | 60 个，不含所有箭头回调 |
| App 对 window.shuding 的调用 | 52 处，涉及 39 个方法 |
| App 安装的键盘监听 | 4 处 keydown、1 处 keyup |
| main/index.ts | 479 行，48 个 IPC handle / on 注册 |
| IPC handler 未显式调用 assertTrustedSender | 9 个；这只是静态检查结果，不等同于已证明存在可利用漏洞 |
| main/ai/service.ts | 1007 行 |
| db/store.ts | 836 行 |
| 编译边界 | 单个 tsconfig 同时包含 main / preload / renderer，启用 DOM 和 Node 类型 |

行数不是重构理由。真正的问题是职责、状态所有者和生命周期没有形成稳定边界；增加第三方运行时后，当前的可信单窗口前提也会失效。

当前基线已通过类型检查和 60 项单元测试。此次审计没有修改应用运行代码。

## 3. 当前架构中的主要问题

### 3.1 App 是页面，也是应用协调器

证据：App.tsx:661 起同时维护 PDF 引擎对象、阅读位置、选区、标注、笔记草稿、AI 会话、语音设备、截图、索引、面板和设置；其中还包含 Markdown 渲染和 PdfPage 的实现。

activateOpenedDocument（约 1140 行）在切书时补写位置、停止索引、重置阅读器、关闭抽屉和清理临时会话。专注切换（约 793 行）也直接协调 DOM 滚动与面板状态。

影响：增加一个平台功能需要进入多组 React state / ref / effect，无法通过稳定接口组合；拆 JSX 到几个子组件不能消除这种耦合。

处理：App 成为组合根。阅读会话、笔记草稿、会话草稿、语音和布局分别有明确所有者，由应用用例协调，React 组件订阅自己需要的状态。

### 3.2 面板、设置和动作语义写死

证据：App.tsx:138 的 DrawerMode 固定为 annotations / note / ai；约 720 行的 settingsTab 固定为 appearance / ai；约 2490 行的 toggleDrawer 同时负责打开 / 关闭及 AI 历史刷新。渲染区域再按这些枚举分支。

影响：插件不能注册新面板或设置页。更细的语义问题是「打开笔记」和「切换笔记面板」并不相同：一个应幂等，另一个可能关闭已经打开的面板。

处理：PanelRegistry、PanelService、SettingsRegistry 分离；提供 open、toggle、hide、dispose 等明确操作。原生面板注册进去，插件走相同挂载机制。统一底层行为，不强迫所有入口错误地共用一个 toggle 命令。

### 3.3 快捷键依赖多个监听器的隐式协作

证据：App.tsx:970、1329、1440、2819 分别安装 keydown；Y 语音还有独立 keyup / blur。Escape 处理自己判断设置、抽屉、选区及专注优先级。EpubReader.tsx:132 只转发 Escape 与全屏专注组合键。

影响：只向 App 增加 Ctrl+I 监听不能保证 EPUB 或插件视图聚焦时可用；新增弹层还会扩大 Escape、输入法和按住 Y 的互相影响。

处理：统一 KeybindingService 和上下文优先级。主进程只路由少量窗口级保留快捷键；渲染层根据顶层弹层、输入状态、阅读器及插件上下文仲裁其他按键。按住动作的释放和失焦回收也纳入统一生命周期。

### 3.4 阅读器缺少共同的运行时接口

证据：PDF 引擎、页面和导航主要在 App 中，EpubReader 则通过 ref 只暴露 next / previous；它还独立处理主题注入、键盘转发和 CFI。shared/document-models.ts 已有 PDF / EPUB ReadingLocation，但上层多数控制流仍区分具体实现。

影响：插件要读取位置、装饰页面或观察可见范围，就容易重新依赖 DOM、PDF.js 对象和格式分支。

处理：ReaderSession + ReaderAdapter。格式实现保留引擎和 DOM；公开中立的位置、能力声明、导航、选区与视口快照。不是要求 EPUB 假装支持已有 PDF 的所有功能，不支持的能力明确返回 unavailable / unsupported。

### 3.5 内容身份、打开会话和视图身份没有贯通

证据：OpenedDocument 已有 id 与 fingerprint，但多数迟到响应检查依赖 fingerprint 和分散的 request ref。useReadingPosition 已通过 fingerprint + source 隔离局部会话，却尚未成为全应用的统一上下文。

影响：指纹只能表达同一本内容，不能完整区分同一本书的两次打开、两个分栏或多个窗口；新的插件异步响应和命令参数流程不能只比对指纹。

处理：明确 BookId、ReaderSessionId、ReaderViewId、WindowId、PluginId。沿用内容指纹和现有打开 ID，建立统一会话版本和取消规则。数据按 BookId 保存，临时任务按会话 / 视图校验。

### 3.6 主进程是启动入口、业务实现和 IPC 路由的混合体

证据：main/index.ts 中包含文件选择、读文件、指纹计算、最近文档保存、窗口管理、权限处理和 48 个 IPC 注册。部分路由做业务处理，部分只是转发。

影响：命令面板、插件和 UI 容易各自走不同路径；将现有 IPC 列表直接当插件 API 会暴露原本只供可信界面的能力。

处理：分离应用服务、操作系统适配器和路由注册。启动入口只组装依赖与生命周期；IPC 是入口适配器，权限和业务规则不能只存在于某个按钮或 SDK 包装中。

### 3.7 单可信窗口的身份与权限假设需要升级

证据：assertTrustedSender（main/index.ts:137）只检查 BrowserWindow 是否存在；document:open、若干标注 / 笔记入口没有显式调用这一辅助方法。媒体许可（约 451 行）同样基于 BrowserWindow 所属关系。当前这是面向应用自身界面的实现，不是第三方插件边界。

处理：HostIdentityRegistry 将 workbench、plugin-runtime、plugin-view 分开，记录所属窗口 / 插件及受控来源；IPC 入口检查 senderFrame、身份和能力。原来的 workbench preload 不注入插件视图，插件使用独立的窄桥接。

不能用 TypeScript 参数类型代替运行时校验，也不能让插件通过 executeCommand 调到高权限内置命令而绕开能力检查。

### 3.8 插件宿主会改变窗口生命周期语义

证据：main/index.ts:459 使用 getAllWindows().length 判断是否重建应用窗口，约 466 行依赖 window-all-closed 退出；主题广播也遍历所有 BrowserWindow。

影响：若照上一版设想加入隐藏插件宿主窗口，它也会被算作「应用还有窗口」，可能导致关闭所有阅读窗口后不退出，或 macOS 点击应用图标时不重建阅读窗口。通用广播也不再等于发给可信主界面。

处理：WindowManager 维护可见工作区窗口；RuntimeManager 维护隐藏宿主。应用退出和 activate 使用工作区窗口计数，主题及业务事件按角色发送。插件运行拓扑是适配器决策，不得泄漏成所有业务模块对 getAllWindows 的依赖。

### 3.9 AI 会话同时承担外部执行与操作系统适配

证据：ai/service.ts 同时管理会话缓存、Pi Agent、工具、提议、存储、安全密钥、工作区选择、Codex 授权和子进程。requestWorkspace（357 行）直接打开系统对话框；runCodex（410 行）直接 spawn。

影响：若插件也要运行获准的外部任务，很可能绕过现有授权，或不得不复用一整个对话服务。反过来，把所有 AI 工具自动注册成公共命令也会错误扩大调用权限。

处理：将 ConversationService、AgentOrchestrator、AiConfiguration、WorkspaceGrantService、ExecutionService 分开。对话、命令与插件通过有调用身份的任务端口申请执行；保持现有工作区选择、批准、取消和归属检查。

### 3.10 数据、语音及类型边界尚不足以支撑插件

- db/store.ts 同时负责迁移、书库、标注、笔记、会话、设置、位置、索引与 OCR。拆 Repository 时还必须保留跨实体事务，不能拆成各自随意提交的函数。
- Note 强制依赖 anchorId，Anchor 依赖 PDF 页码 / 矩形。现有 PDF 功能可以继续使用，新的公开 API 则不该让 EPUB 笔记伪造 PDF 矩形。区分 Annotation、QuoteRef 和 NoteSource，通过兼容适配器读取旧记录，必要的 schema 演进单独迁移。
- asr/service.ts:8–9 使用单个进程和全局 listener。需要明确单活跃麦克风会话策略和归属，而不是新窗口 / 插件开始录音时替换回调；不必为每个视图启动一个模型进程。
- 现有 tsconfig 同时提供 DOM 与 Node 类型，缺少跨进程导入约束。新的 SDK 不能因此意外依赖 Electron / Node 或应用实现。

## 4. 已经合理的模块应保留

不把重构等同于重写：

- main/reader/focus.ts 的原生全屏控制及状态恢复保留，改由服务适配器调用。
- reader/position.ts、reading-position.ts 和 useReadingPosition 的位置校验、合并写入及切书保护保留，接入统一会话身份。
- appearance/service.ts、validate.ts 的文件校验、资源限制、监听及恢复保留；外观文件格式不变。
- OCR worker、几何处理、缓存和取消语义保留，复用新的任务 / 身份基础能力。
- quoteGeometry、OCR text layer、Markdown / KaTeX 等具体渲染实现保留并移动到所属功能。
- PDF.js、epub.js、React、Electron、Pi 和 SQLite 暂不更换。

已有测试是行为契约。优先建立新的调用边界，然后通过适配器逐段迁移，不使用整文件覆盖或回退提交来抹掉其他正在工作的功能。

## 5. 新架构：按职责分模块，按进程装配

```text
应用装配层
  main 启动 / workbench 渲染入口 / 不同角色 preload
              │
              ▼
工作台层
  Shell / PanelHost / OverlayHost / SettingsHost / CommandPalette
              │
              ▼
功能应用服务
  书库 / 阅读会话 / 标注与笔记 / AI 会话 / 外观 / 语音
              │
              ▼
端口与基础能力
  命令 / 键位与上下文 / owner 与回收 / 任务 / 能力授权
              │
              ▼
平台适配器
  Electron IPC / SQLite / 文件选择器 / 进程 / PDF / EPUB

插件 SDK → 插件边界与 Broker → 获准的功能端口和工作台贡献
```

这些首先是模块边界，不是新增微服务进程。主进程负责可信资源，渲染层负责本窗口的界面与阅读器引擎；通过显式的接口、装配和类型协议连接。

### 5.1 状态作用域

| 作用域 | 拥有什么 | 何时回收 |
| --- | --- | --- |
| 应用 | 文档资源、数据库、凭据、外部任务、插件管理、主题偏好 | 应用退出或明确撤销 |
| 工作区窗口 | 面板实例、设置页、命令框、焦点历史、当前阅读会话引用 | 关闭该工作区窗口 |
| 阅读会话 | 打开状态、导航、选区、视图、恢复完成状态、临时观察订阅 | 换书 / 关闭会话 |
| 笔记 / 对话草稿 | 绑定窗口及书籍 / 对象的未提交内容 | 明确提交 / 放弃或所属窗口关闭；不能因隐藏面板丢失 |
| 插件 | 注册项、能力租约、订阅、任务及插件私有数据命名空间 | 停用清理运行资源；数据另行保留或删除 |
| 任务 | 取消令牌、授权范围、进度、所属者、结果 | 按该任务明确的结束策略 |

切书需要取消旧视图的迟到响应，但不能笼统地把所有持久会话和获准后台任务都作为阅读 DOM 子任务杀掉。各任务明确跟随窗口、阅读会话、插件还是自身授权；初次迁移保持当前取消行为，再单独演进后台策略。

### 5.2 依赖规则

1. 组件调用所属功能 controller / facade，不直接调用 window.shuding。
2. 功能应用服务依赖端口与纯契约，不直接 import Electron、DOM 或其他功能的内部实现。
3. PDF / EPUB 适配器拥有具体引擎与 DOM；主进程资源适配器拥有 fs、dialog、spawn。
4. platform 基础能力不 import 任意功能实现；跨功能协调发生在明确的应用用例或装配层。
5. 插件只依赖公开 SDK；不能 import src/renderer、src/main 或数据库连接。
6. 端口定义按需要建立，不为每个纯函数套一个 service，不引入一个新的万能 Store / EventBus / IoC 框架。

## 6. 需要形成的关键服务

| 服务 | 边界 |
| --- | --- |
| WorkbenchService / PanelService | 实例化、打开、切换、隐藏、恢复和销毁面板，不拥有 AI / 笔记业务数据 |
| SettingsRegistry | 设置页面与 schema 入口，实际配置仍由各功能服务管理 |
| DialogService | 弹层栈、优先级、焦点恢复、取消；工作区授权规则属于授权服务 |
| ReaderSessionService | 书籍会话、当前视图、位置与能力；不判断读完 |
| ReaderAdapter | PDF / EPUB 引擎、导航、选择与可见性事实，不拥有插件统计 |
| LibraryService / DocumentService | 书库元信息、文件授权句柄、指纹与资源加载，不暴露任意路径读取 |
| AnnotationService / NoteService | 标注和笔记的业务校验、事务用例及数据仓库端口 |
| ConversationService / AgentOrchestrator | 会话和跨书编排，不直接打开系统目录框或管理任意进程 |
| WorkspaceGrantService / ExecutionService | 用户选择目录、授权、执行、取消与归属；不依赖 AI 会话才能使用 |
| VoiceSessionService | 音频捕获会话、独占策略、转写路由和失焦清理 |
| AppearanceService / PreviewSession | 持久偏好与临时预览分开；不改现有主题文件约定 |
| PluginManager / CapabilityBroker | 安装、生命周期、身份、API 适配、权限与资源回收，不提供进度专属接口 |

原有 notes、AI、设置和标注都是原生功能模块，先注册为工作台贡献，不需要为了统一形式就全部变成外部插件。可卸载扩展与必需的应用基础功能有不同发布与可用性要求。

## 7. 中英文命令索引的具体设计

### 7.1 内置命令的元数据

```json
{
  "id": "workbench.settings.open",
  "titles": { "zh-CN": "打开设置", "en": "Open Settings" },
  "aliases": ["settings", "preferences", "prefs", "设置", "偏好"],
  "keywords": { "zh-CN": ["配置"], "en": ["config", "configuration"] },
  "target": "workbench"
}
```

所有内置命令必须提供中英文标题。插件至少提供一个标题，推荐中英本地化和常用别名；第三方没有声明中文时，不凭空声称引擎能翻译任意中文词。当前显示语言只影响呈现，不限制索引其他语言。

### 7.2 检索与排序

1. 启动时索引本地核心描述和已启用插件的静态清单，不执行插件 handler。
2. 规范化大小写、全半角、分隔符与词边界，保留原文范围以供正确高亮。
3. 同时索引中英文标题、分类、显式别名、关键词与命令 ID；拼音为额外字段，不是英文搜索的替代品。
4. 支持完整词、前缀、单词首字母、顺序模糊匹配和多 token 混合输入。
5. 精确 / 前缀标题匹配优先，接着是别名与词边界匹配，再考虑弱模糊匹配；最近使用和上下文作为有限加权，不能压过明显更准确的结果。
6. 命令 ID 作为程序与高级检索字段，不让所有插件共有的 ID 前缀污染普通搜索。
7. 中文界面输入英文时，候选保留中文主标题并显示匹配的英文名称，用户能理解为什么命中。

### 7.3 必须通过的例子

| 输入 | 预期 |
| --- | --- |
| 设置 / settings / set / prefs | 找到打开设置 |
| 主题 / theme / appearance | 找到主题相关命令 |
| 专注 / focus / toggle focus / fcs | 找到专注相关命令 |
| 笔记 / note / notes | 找到笔记相关命令 |
| focus 专注 | 可跨中英字段匹配同一命令 |
| THEME / 全角英文 | 与相应普通英文得到一致的核心结果 |
| 输入法组字中的 Enter | 不意外执行命令 |

搜索是纯本地模块，不请求模型翻译，不依赖网络，不激活全部插件。单元测试覆盖匹配、排序、同分稳定性和高亮范围；UI 测试覆盖中英文混合及输入法。

## 8. 命令系统的运行拓扑

统一的是逻辑语义与执行规范，不是强迫所有界面变化都绕主进程一圈：

- CommandCatalog：核心与插件的描述索引，工作区窗口保留可检索投影。
- Workbench CommandService：解析用户意图、获取窗口 / 阅读会话快照、校验参数与可用性，路由执行目标。
- Workbench handler：打开面板、弹出选择器等本窗口操作。
- Host handler：文件、存储、系统窗口等可信操作，通过强类型 IPC 调用并在主进程再次校验。
- Plugin handler：由宿主管理的插件运行时处理，身份和能力来自绑定连接。

target 与 owner 来自可信注册，调用者只提交 commandId 和参数，不能自报 user / trusted 或选择任意执行目标。插件请求内置命令时，同样经过调用者策略和能力校验。

将 open / enter / exit 的幂等语义与 toggle 分开。按钮可以绑定 toggle，命令框可以展示明确的 open / enter 操作；它们复用底层 controller，而不是复制实现。

受限的 when / enablement 上下文从 ReaderSession、Workbench 和真实授权状态派生。插件只能修改自身命名空间中的上下文键，不能伪造系统信任或授权状态。

## 9. 生命周期与窗口身份

提供 owner 绑定的注册和 DisposableScope。插件停用、会话切换、面板销毁和任务取消分别触发自己的清理路径，不能只指望作者在 unload 中手动列举。

WindowManager 记录 workbench、plugin-runtime、plugin-view 及其 ownerWorkbenchId；只统计真正的工作区窗口来决定 activate / 退出。角色专属 preload 与端口分离，所有既有 IPC 先补统一的入口校验。

延续之前的默认无 Node 隔离方向，但运行拓扑由 PluginRuntimeAdapter 封装。不能先把「每插件一个隐藏 BrowserWindow」扩散进所有业务，再补生命周期修修补补。隔离方案要验证跨插件数据边界、IPC 身份、网络通路、崩溃与内存，再开放不受信任的第三方代码。

如果分阶段先用打包的第一方插件验证 SDK，该阶段只能加载随应用交付的代码，不把它冒充已经安全开放的本地第三方插件系统。第一方插件仍使用同一公共 API，不拥有额外进度后门。

## 10. UI 贡献与阅读进度插件

原生模块与插件使用统一的贡献描述，但 UI 执行方式分开：原生小组件由宿主渲染结构化模型，复杂插件视图使用隔离渲染环境。不能将 React 闭包跨 IPC 传递，也不能把插件 CSS 自动注入应用全局。

首批挂载点以真实功能为准：library.book.meta / indicators、reader.footer、reader.page.corner、reader.decorations、reader.selectionMenu，以及面板、弹层和设置注册。

阅读进度插件所需的数据流：

```text
PDF / EPUB 适配器
  → ReaderSession 的稳定位置与可见范围
  → 主进程前台事实 + 受控观察流
  → 获准的进度插件
  → 插件私有记录与汇总
  → 书库指标 / 页角标记 / footer / 地图 / 成就
```

进度算法、阈值、计数、完成与成就展示代次都在插件里。核心分段服务可供朗读、引用、Agent 等共同使用；只在真正请求时工作。无观察订阅时不采样。

没有插件贡献时 footer 高度为零；隐藏面板不等于卸载插件，停用插件则必须撤销它的全部贡献、任务和订阅。

插件数据使用独立命名空间，不往核心 readingStates 再增加统计字段。既有 SQLite 迁移与用户数据兼容保留。旧进度数据若需要恢复，通过一次性受控迁移完成，不重新暴露应用数据库。

## 11. 建议目录与依赖落点

```text
src/app/                       # 入口、装配、不同角色 preload
src/platform/
  commands/                    # 契约、索引、匹配、路由与执行规范
  keybindings/                 # 按键上下文与保留键路由
  lifecycle/                   # owner、取消与回收
  ipc/                         # schema、角色、强类型端口
  tasks/                       # 通用任务句柄与取消，不含 OCR / Codex 业务
src/workbench/
  shell/ panels/ dialogs/ settings/ contributions/ command-palette/
src/features/
  library/ reader/ annotations/ notes/
  conversations/ agents/ appearance/ ocr/ indexing/ voice/
src/infrastructure/
  electron/ sqlite/ files/ processes/
src/extensions/                # 管理、Broker、运行时适配、插件数据
packages/plugin-api/           # 公开、无 DOM / Node 实现依赖的契约与代理
packages/plugin-ui/            # 宿主组件模型与插件视图辅助
plugins/reading-progress/      # 可选业务插件
```

功能模块按实际需要拥有 contracts、application、main / renderer 适配器，而不是给所有文件机械生成同样层数。初期继续保留原文件的兼容导出，逐个迁移调用者；待调用清零再删除旧入口。

## 12. 渐进迁移顺序与完成条件

| 阶段 | 变化 | 完成条件 |
| --- | --- | --- |
| 0：行为与依赖基线 | 保留现有测试，补状态归属 / 依赖规则与关键交互基线 | 不改变现有用户行为；不丢数据；能检测新跨层依赖 |
| 1：可信边界与装配 | WindowManager / Identity、角色 IPC、领域 Repository 和基础端口 | 既有调用仍工作；隐藏宿主不改变应用退出语义；无检查遗漏的新入口 |
| 2：工作台与动作服务 | Panel / Settings / Dialog、语义化控制器、统一 Keybinding | 原有按钮通过服务工作；打开与切换语义正确；草稿不因隐藏 / 专注丢失 |
| 3：命令面板 | 双语元数据、纯本地搜索、上下文、Quick Input、主题预览 | 中英文验收矩阵、EPUB 聚焦、IME、Y 语音、Escape、窄窗与预览取消通过 |
| 4：阅读器会话与适配 | 将 PDF 页面和行为移出 App，统一 PDF / EPUB 会话、定位与可见性 | 同一本书重复打开、分栏、快速切换、重排和迟到响应有统一保护 |
| 5：插件平台纵向闭环 | 公共 SDK、贡献、运行时、私有数据、生命周期和权限 | 插件能够做真实功能；第三方运行之前完成隔离验收 |
| 6：进度插件与开发体验 | 用公开 SDK 复现原功能，配模板、重载、诊断及迁移 | 不改 App 即可安装 / 替换；关闭后零 UI、零计时、零统计写入 |

阶段 1 的 Repository / AI 拆分按触及范围增量推进，不要求先完成全部领域迁移才做命令框。阶段 2–3 中可先通过现有 reader controller 适配，避免让用户等待一次全量重写。

主题设置当前自动保存；命令框的选择预览增加独立 PreviewSession，取消不写盘，提交再走原保存服务，不假装调用现有自动保存函数就已经支持撤销预览。

## 13. 架构验收必须能自动执行

- 分离 main、renderer、shared、plugin-sdk 的类型 / 构建边界，配合导入规则，阻止 renderer 引入 Node 实现及插件引入应用内部模块。保留 bundler 的进程入口语义。
- 使用依赖图或 AST 检查约束：App 不导入 PDF 引擎、IPC 业务方法或 AI 实现；平台基础模块不依赖功能实现；组件不直接调用 window.shuding。
- CommandSearch 用数据驱动测试覆盖中英文、别名、模糊匹配、排序和高亮。
- 命令从按钮、键位和面板执行得到一致的动作语义；取消、权限拒绝和上下文失效有独立结果。
- 替身 ReaderAdapter / HostBridge 使功能用例测试不依赖整个 Electron 和 3800 行 App；保留少量真实 Electron 集成测试验证边界。
- 增加针对同书重复打开、异步返回、面板草稿、插件卸载、跨角色 IPC 及隐藏窗口生命周期的测试。
- 复用既有主题、PDF / EPUB 位置恢复、全屏、笔记、工具卡片与 OCR 回归，确认不是通过删测试获得通过。

不以目录数量或 App 缩短到某个行数作为成功标准。实际标准是：每种状态有明确所有者，每个外部能力有真实边界，每个插件贡献能独立注册和回收，用户操作有稳定语义。
