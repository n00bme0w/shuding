# 插件平台与 Ctrl+I 命令面板设计

日期：2026-11-20。状态：设计提案，尚未实施。本文不重新启用已经撤销的阅读进度系统。

架构审计修订：后续已根据当前代码形成 [架构缺陷分析与渐进重构方案](2026-11-20-workbench-architecture-refactor.md)。本文保留产品、插件能力和生命周期方向；具体状态归属、目录、进程装配和迁移次序以后续审计方案为准。中英文名称、英文别名均为一等搜索字段，不依赖中文输入。

## 1. 决策摘要

建立三项长期基础能力：统一命令系统、受控的工作区 / 阅读器扩展 API、隔离的插件宿主。Ctrl+I 是命令系统的主要交互入口；工具栏、菜单、快捷键及未来 Agent 也通过同一个执行入口工作。

借鉴 VS Code 的清单贡献点、上下文条件、延迟激活和扩展宿主，借鉴 Obsidian 的插件生命周期、简洁的开发接口与本地插件工作流。不要直接复制任何产品的内部 API，也不承诺兼容它们的插件二进制 / 运行代码。

以独立的第一方「阅读进度」插件作为平台的验收案例。它必须只使用公开 SDK，能完整呈现此前的逐页标记、书库进度、阅读地图、自动读完和成就；禁用后必须同时停止采样和写入，移除全部界面及占位空间。核心不内置完成判定。

## 2. 参考项目的实际做法

| 项目 | 已查阅的公开实现 / 文档 | 值得采用的部分 | 书钉需要自行决定的部分 |
| --- | --- | --- | --- |
| VS Code | Command Registry、Command Service、Commands Quick Access 源码；Contribution Points、Activation Events、When Clauses、Extension Host、Quick Picks 文档 | 命令元数据与执行分离；统一调用；清单在激活前可见；按事件启动；条件化菜单；可取消的异步选择 | 阅读器的稳定定位、阅读可见性、书库挂载点；插件权限的实际边界 |
| Obsidian | 官方 obsidian.d.ts 中的生命周期 / 命令 / 视图 / 存储接口、sample plugin 源码、插件安全说明 | addCommand / registerView / addStatusBarItem 等易用接口；卸载时回收事件；本地插件；设置和插件私有数据 | 不把宿主 DOM、整个应用对象或桌面权限直接交给默认插件 |
| Electron | Security、WebContents、Web Workers 官方文档 | 可信与不可信 WebContents 分离；窄 preload；校验 IPC 发送者；禁止插件 Node 集成 | 设计插件身份、文件 / 网络代理、撤销授权、工作区范围和资源预算 |

特别注意：VS Code 的桌面扩展宿主进程与 Obsidian 的桌面插件并不天然构成最小权限沙箱。进程隔离解决一部分稳定性问题，不能据此声称插件无法任意读文件或联网。

## 3. 用户使用命令面板的流程

### 3.1 默认入口

- Windows / Linux：Ctrl+I；macOS 默认 Cmd+I，可在快捷键设置中改成 Control+I 或其他组合。
- 可增加 F1 别名；保留书钉已经使用的 Ctrl+Shift+P 分屏快捷键，不直接照抄 VS Code 的绑定。
- 书库、PDF、EPUB iframe、AI 输入框和插件视图中都能打开。在 EPUB / 插件内容中也由统一快捷键服务转交宿主处理，不依赖事件能冒泡回 App。
- 这是当前应用窗口的快捷键，不用系统级 globalShortcut 去抢占其他应用。
- Ctrl+I 会与部分富文本编辑器的斜体键冲突：允许用户重新绑定；编辑器上下文也可以显式覆盖。输入法组字期间不把确认候选的 Enter 当作执行命令。

### 3.2 打开之后

面板出现在阅读区上方附近，输入框自动获得焦点，下方直接显示当前可用和最近使用的命令。不要求用户先输入 `>` 或记住命令 ID。

例如输入「设置」「主题」「笔记」「专注」「页码」，分别出现：

- 设置：打开设置
- 外观：切换主题
- 笔记：打开当前书籍笔记
- 阅读：进入 / 退出专注模式
- 阅读：跳转页面…

同时索引中文名称、英文名称、英文别名、关键词和拼音首字母，显示语言不限制检索语言。输入 settings / set / prefs 可找到设置，theme 可找到主题，focus 可找到专注；英文名称不是中文标签的附带字段。排序先保证匹配质量，再考虑当前上下文和最近使用记录；不能让一个常用但明显不匹配的命令长期排在准确结果前面。

列表优先保持 6–8 行的稳定范围，必要时虚拟化。第一行始终是命令标题，快捷键和插件来源弱化显示；不展示内部堆栈、完整权限清单或冗长说明。无结果时提供清晰的空状态，不擅自把输入交给 AI 或 shell。

面板沿用现有主题。进入 / 退出采用短促的透明度与轻微位移，不让整个阅读区缩放，不在每次输入时动画改变列表宽高；开启减少动态效果时取消空间运动。使用 combobox / listbox 语义和稳定候选 ID 管理选择，异步结果更新不能把键盘选中的条目突然换成另一个命令。

### 3.3 执行、参数、取消

- 上下键选择，Enter 执行，Escape 返回上一级或关闭。
- 「跳转页面…」接着显示页码输入；「切换主题…」接着显示主题列表及预览。这些通过同一 Quick Input 服务实现，不让各功能再创建一套弹窗。
- 输入校验直接放在输入区域。异步列表显示局部加载状态，旧查询带取消令牌，迟到结果不能覆盖新查询。
- 改主题可预览，Escape 恢复预览前状态，Enter 确认。这个临时预览应在现有自动保存的主题设置外加一层会话，不改坏 appearance.json 的保存约定。
- 普通开面板命令执行后关闭命令框，并把焦点交给目标面板；操作被取消时恢复原来的阅读位置、选区和焦点。书籍已经切换或原元素已销毁时不强行恢复旧 DOM。
- 专注模式下打开命令框不退出全屏；命令框覆盖书页时，阅读可见性事实应反映该遮挡。
- 命令框打开时，由上下文键位服务暂停按住 Y 语音、页内导航等不应穿透的快捷键；Escape 先关闭当前参数层 / 命令框，再处理背后的抽屉或专注模式。
- 长任务交给统一任务服务，提供进度、取消和结果入口，不能让命令框无限等待。

命令面板只浏览和检索本地清单时，不启动所有插件、不读取整本书，也不主动访问网络。

### 3.4 快捷访问的扩展

平台预留 QuickAccessProvider，用于书籍、章节、标注等异步候选项。第一版先把命令搜索、参数输入和主题选择做完整，再开放额外前缀；避免一次加入太多用户必须记忆的语法。

插件提供的候选项只能返回结构化数据，不返回任意 HTML。可用性与权限在执行时再次检查，不能只靠候选项是否显示来判断。

## 4. 命令系统是应用基础设施

命令注册表存放：ID、标题、分类、别名、关键词、参数 schema、显示条件、可执行条件、所属模块 / 插件、激活入口及调用者策略。

| 概念 | 含义 |
| --- | --- |
| commandId | 稳定的程序接口，如 workbench.openSettings、reader.toggleFocus |
| title / aliases | 用户可检索的名称，可本地化，不作为程序调用标识 |
| when | 某个菜单 / 位置是否展示，和权限无关 |
| enablement | 命令当前能否执行；也适用于命令框、快捷键和程序调用 |
| argument schema | 参数的类型与边界，在进程边界再次校验 |
| owner | 由宿主登记的所属身份，不能取信于消息里自报的 pluginId |
| invocation context | 触发窗口、书籍会话、位置、调用者及取消令牌 |
| caller policy | 哪些调用者可调用，以及是否需要真实用户触发或额外授权 |

命令面板、快捷键、菜单和按钮只保存 commandId，不各自复制执行逻辑。CommandService 依次处理上下文、参数、可用性、授权、延迟激活、执行、取消和结果。日志记录命令 ID、耗时、所属插件与结果，不默认记录选区全文、提示词或含敏感信息的参数。

采用命名空间：内核命令属于 workbench.* / reader.* 等保留空间，插件命令属于其插件 ID 的子空间。重复 ID 是错误，插件不能覆盖核心实现。用户可以修改快捷键；快捷键覆盖与覆盖命令实现是两回事。

条件表达式使用受限的声明式语法，例如 `reader.hasDocument && reader.kind == 'pdf'`，不执行来自清单的 JavaScript。对于用户主动搜索到但暂不可执行的命令，可以显示灰态及简短原因，例如「先打开一本书」。

书籍相关命令默认绑定触发时的 bookId + documentSessionId。弹出选择器后若上下文失效，明确重新选择或返回失效结果，不能把原本针对 A 书的动作悄悄应用到 B 书。

## 5. 核心和插件的边界

| 核心长期提供 | 插件负责 |
| --- | --- |
| 书籍身份、格式解析、页码 / CFI 定位、基础渲染、位置恢复 | 已读规则、统计口径、阅读目标、完成阈值 |
| 中立的视口、窗口前台、遮挡和交互事实 | 根据事实推断某页是否读完 |
| 命令注册、面板布局、菜单、快捷键和任务生命周期 | 插件自己的命令和操作 |
| 私有存储、事务、授权、跨进程通信和资源管理 | 插件自己的数据模型、迁移、展示逻辑 |
| 语义主题变量、宿主原生组件和隔离的自定义视图 | 阅读地图、进度条、成就、番茄钟、卡片、专题工作流 |

判定核心接口是否合理的标准：没有进度插件时，它仍对其他插件有用。例如可见范围也服务于阅读标尺、朗读跟随和按视口翻译；稳定文本段也服务于引用、闪卡和 Agent 上下文。核心不提供 `markPageRead()` 或 `isBookFinished()` 这类阅读进度业务接口。

第一方插件也只能走公开 SDK。禁用插件不应要求核心为它留任何特殊分支。

## 6. 插件清单与激活

以下为提议格式，不是当前已存在的接口：

```json
{
  "manifestVersion": 1,
  "id": "org.shuding.reading-progress",
  "name": "阅读进度",
  "version": "1.0.0",
  "engines": { "shuding": "^1.0.0" },
  "apiVersion": 1,
  "main": "dist/main.js",
  "runtime": "sandbox",
  "activationEvents": [
    "onReaderOpened",
    "onContributionRequested:library.book.indicators"
  ],
  "capabilities": {
    "library.metadata": { "scope": "library" },
    "reader.exposure": { "scope": "openBooks" },
    "documents.structure": { "scope": "openBooks" },
    "storage.own": true,
    "ui.contribute": true,
    "ui.present": true
  },
  "contributes": {
    "ui": [
      { "id": "librarySummary", "slot": "library.book.meta" },
      { "id": "libraryIndicator", "slot": "library.book.indicators" },
      { "id": "readerSummary", "slot": "reader.footer" },
      { "id": "pageState", "slot": "reader.page.corner" }
    ],
    "commands": [
      {
        "id": "org.shuding.reading-progress.openMap",
        "title": "阅读进度：打开阅读地图",
        "keywords": ["已读", "未读", "进度", "reading progress"],
        "enablement": "reader.hasDocument"
      },
      {
        "id": "org.shuding.reading-progress.openAchievements",
        "title": "阅读进度：查看读完成就"
      }
    ],
    "views": [
      { "id": "readingMap", "title": "阅读地图", "entry": "dist/map.js" }
    ],
    "settings": {
      "readingSpeed": { "type": "number", "default": 900 },
      "showPageMarkers": { "type": "boolean", "default": true }
    }
  }
}
```

`engines.shuding` 的版本区间是格式示意；发布 SDK 时依据届时实际应用版本设定，不是声称当前 0.1.0 已到 1.0。不联网、不读取原文、不执行本机程序的插件不需要声明对应权限。可见性中的字数可以由结构接口给出统计元数据，不必暴露正文。

清单在插件未启动时就被索引。可由命令贡献自动推导对应命令的激活条件，不要求作者重复填写 onCommand。进入命令框检索「阅读地图」只读元数据；用户执行命令或已启用插件首次收到 onReaderOpened 时才启动它。

书库请求已声明的指标贡献时也能触发激活，因而启动后尚未打开书籍也可以展示已有记录。启用插件时若书籍早已打开，宿主补发当前会话快照，不要求用户重新打开书籍。只读清单不等于自动激活一个尚未启用的插件。

生命周期：发现 → 清单校验 → 用户启用 / 授权 → 按需启动 → 激活 → 停用 → 回收。激活函数返回前后发生的注册都归属当前插件；卸载时宿主强制清理，不只依靠作者主动写好 deactivate。

依赖区分必须依赖和可选依赖；安装前检查版本、缺失依赖及环。插件之间通信使用声明的导出能力和 schema，不直接 import 对方内部文件。

## 7. 插件运行环境与真实权限

### 7.1 默认运行环境

默认插件在独立、无 Node 的浏览器沙箱环境运行。第一阶段可实现为每个已激活插件一个独立来源 / session 的隐藏 WebContents，计算代码运行在其专用 Worker；复杂 UI 使用同样受控的独立视图。使用独立来源避免插件之间共享浏览器存储或拿到彼此能力。

插件不与主界面共用 React 根，不直接拿宿主 DOM、window.shuding、Electron、require、process、fs 或 child_process。插件包脚本只能从安装包受控资源地址加载；禁止远程脚本、任意导航、新窗口和默认外连。

独立进程 / WebContents 的实际进程数量、内存和异常传播需要原型测量，不能仅凭创建了 Worker 就宣称完成 OS 级隔离。按激活和视图可见性管理实例与资源预算，避免为每个命令或挂载点创建一个进程。

### 7.2 权限代理

所有外部能力由主进程 Capability Broker 提供，通过绑定身份的端口访问：

- 读取书籍元数据与结构、读取原文、修改笔记、获取二进制源文件分开授权。
- 插件私有存储只访问自己的命名空间；不开放应用 SQLite、数据库连接或任意 SQL。
- 工作区文件访问使用用户选择目录后生成的句柄；检查规范路径和符号链接，限制操作类型。不把路径字符串本身当作授权。
- 网络通过宿主代理，限制声明 / 授权的目标，并检查重定向；插件视图和运行环境自身不能绕过代理直接 fetch。
- 本机执行是单独的高权限能力，由现有工作区 / 外部任务服务承接，显示执行者、目录和实际操作。给插件增加 `process: true` 并不会自动产生有效系统沙箱。
- 插件只能调用明确开放给它的命令；不能通过调用某个高权限内置 commandId 绕过文件或执行权限。

插件启用时展示一次易读的权限摘要，普通读取不逐页重复确认。新增权限、项目外操作、运行外部程序等再按相应授权策略处理。权限撤销时终止订阅和未完成请求。

确实需要任意 Node 模块 / 原生库的扩展，可在后续设计单独的「本机受信任扩展」模式，明确它具有更广的桌面权限。它不是默认模式，也不混用默认沙箱的安全承诺。

### 7.3 当前代码必须先补的边界

现有 App/preload 面向可信主窗口，不能直接给插件复用。当前部分信任判断依据 BrowserWindow 所属关系；添加插件 WebContents 后，需要明确区分 workbench / plugin-runtime / plugin-view 的角色，并检查 senderFrame 与受控来源。

先审计全部现有 IPC：已有主窗口通道只允许 workbench 调用；插件只暴露窄的插件桥接，主进程根据端口身份识别 pluginId。禁止提供 `invoke(channel, ...args)`、任意方法名或任意应用内部命令的透传接口。

能力代理、存储配额、资源路径和授权必须在可信边界重新检查，不能只由 SDK 在插件自己的 JS 中检查。

安全验收必须覆盖 Worker 和自定义视图两条通路，包括 fetch / XHR、WebSocket、导航、资源加载及浏览器其他外连能力（例如 WebRTC / WebTransport）。CSP 不能代替全部网络边界；若原型不能阻断未授权通道，就不能发布「严格无网络插件」的承诺，需要收紧可执行视图能力或采用额外的受限运行环境。Electron / Chromium 也不是针对其自身漏洞的无条件安全保证。

RPC 协议只传可序列化请求、结果与事件，包含请求 ID、协议版本、会话、截止时间和取消通知；限制消息大小及速率。错误区分取消、不可用、拒绝授权、上下文失效和执行失败，不把取消当成异常弹窗。调用者身份由连接绑定，不能靠 payload 的 caller 字段认证。

## 8. 两种互补的 UI 扩展能力

### 8.1 宿主原生贡献

常用小界面使用宿主渲染的结构化模型：Text、Icon、Button、Badge、Progress、Ring、List、虚拟网格等。命令通过 ID 绑定，状态通过序列化更新传递，不能把 React 组件闭包跨进程传过去。

建议开放的通用挂载点：

| 挂载点 | 使用案例 |
| --- | --- |
| library.book.meta | 书籍状态、标签、进度、同步提示 |
| library.book.indicators | 小进度条、索引状态、下载状态 |
| reader.footer | 进度、朗读控制、阅读计时、插件状态 |
| reader.page.corner | 已读徽标、页内任务、页面状态 |
| reader.decorations | 阅读标尺、重点区域、批注辅助 |
| reader.toolbar | 插件动作，超过空间后折叠 |
| reader.selectionMenu | 翻译、摘录、制卡等动作 |
| workbench.panels | 侧栏 / 底部 / 独立面板 |
| workbench.popovers | 锚定按钮的地图或选择器 |
| workbench.overlays | 受宿主管理的模态界面与展示效果 |
| settings.plugins | 自动生成或插件专有的设置页面 |

挂载点需要明确排序、尺寸、焦点和冲突处理。无贡献时占用零空间；多个 footer 贡献不能各自无限加高，采用状态项聚合或可切换区域。页面装饰默认不截获选区或鼠标事件，不改变 PDF / EPUB 内容布局。

宿主按可见页批量请求装饰，使用 documentSessionId + layoutRevision 丢弃过期响应。不要对一万页同时创建 DOM 或每秒重渲染整个 PDF 阅读器。

### 8.2 隔离的自定义视图

复杂图表、地图、卡片编辑器等可使用隔离视图，插件自己运行 React / Canvas / WebGL。宿主提供面板框架、主题变量、焦点及消息协议；插件 CSS 只影响自己的视图。

插件通过消息申请定位、读文本等能力，由宿主校验。禁止直接访问主应用 DOM，禁止把主应用 preload 注入该视图。视图关闭与插件停用时回收实例，未保存状态通过受控存储保持。

插件包的 UI 样式不自动变成全局主题 CSS。已有主题系统继续使用既有格式；插件可以声明主题贡献，由用户选择后再应用。主题本身仍可保持无脚本内容包。

## 9. 阅读器公开接口：事实与策略分离

### 9.1 稳定身份与定位

- bookId：沿用内容指纹；文件移动不改变书籍身份。
- documentSessionId：每次打开产生，防止旧请求写入新会话。
- readerInstanceId / windowId：区分窗口及分栏，避免双计数。
- Locator：统一 PDF 页 / 页内区域、EPUB CFI / 文本范围；插件不依赖阅读器 DOM。
- contentRevision 与 layoutRevision 分开，字体 / 缩放属于布局变化，不能直接等同书籍内容改变。

### 9.2 中立可见性观察

提议的 ReaderObservationService 在有订阅时工作，输出：

```ts
type ExposureSnapshot = {
  streamId: string;
  sequence: number;
  monotonicTimeMs: number;
  documentSessionId: string;
  bookId: string;
  windowId: number;
  readerInstanceId: string;
  foreground: boolean;
  readerHasInteractionFocus: boolean;
  idleMs: number;
  obscuredByModal: boolean;
  units: Array<{
    unitId: string;
    locator: Locator;
    visibleFragments: NormalizedRect[];
    geometryRevision: string;
    source: 'native-text' | 'ocr-text' | 'image';
    textLength?: number;
  }>;
};
```

这是 API 语义示意，后续会补完整 TypeScript 定义。主进程提供前台 / 聚焦和可信时间；阅读器适配器提供经过裁剪的内容范围与遮挡事实。事件只包含实现功能需要的元数据，不转发原始按键、聊天内容或选区正文。

窗口隐藏、最小化、书籍切换、命令框 / 模态遮挡和交互区域变化需要明确状态转换。计算慢时合并或丢弃陈旧快照，序号及时间间断让插件识别中断，不能积压后补计整段时间。订阅可指定采样间隔，宿主统一调度，最后一个订阅消失后停止采样。

### 9.3 稳定的内容单元

PDF 单元可直接对应实际页；EPUB 通过通用的文档分段服务申请稳定的 CFI 文本段，包含封面和无文字章节。分段策略及版本必须明确并缓存，不能拿窗口重排后的临时页数作长期标识。

分段服务只是文档结构能力，可供引用、朗读和 Agent 使用，不负责「这些段读过没有」。阅读进度插件选择策略、保存策略版本并管理自己的记录。

## 10. 阅读进度插件如何复现旧体验

### 10.1 插件自己的策略与数据

插件订阅可见性事实，内部实现此前的网格覆盖与停留算法。例如初始兼容规则可沿用：

- 4×8 网格，至少 29 格取得有效曝光；格子曝光阈值 800 ms。
- 有文字时根据字数设置 8–90 秒的有效停留阈值，图像页默认 20 秒。
- 刚跳到一页的第一次采样不记停留；短暂翻到末页不补记前面的页。
- 后台、空闲、遮挡或采样中断不补计；多栏显示同一单元时合并覆盖，同一秒不能重复累加。
- OCR 范围或内容几何不兼容时，不沿用错误的部分覆盖；已经确认的已读状态保持稳定。

以上规则属于插件，可配置和演进，核心无需了解数字 29 或「读完」。需要说明这是对有效阅读行为的推断，不是检测用户是否理解了内容。

插件私有存储按 bookId + unitStrategyVersion 保存页面证据和汇总。完成状态、已读数量、完成时间及展示记录都在插件命名空间；不存在核心 readingStates 表里的新完成字段。

### 10.2 对应的界面

| 旧体验 | 公开扩展能力 |
| --- | --- |
| 每页未读 / 阅读中 / 已读徽标 | reader.page.corner / decorations |
| 书库每本书的进度 | library.book.meta / indicators |
| 底部已读数量、百分比、剩余量 | reader.footer |
| 阅读地图及首个未读跳转 | popover 或 panel + 文档定位 API |
| 自动读完成就 | overlay + Ring / Icon / Text / Button，或隔离自定义视图 |
| 误判后重新记录某页 | 插件自己的命令和数据修改 |

读完全部单位后插件提交自己的状态事务，再申请成就展示。正常流程自动完成，无需手动确认读完。展示使用插件 / 书籍 / 完成代次的 dedupeKey，避免多窗口和重开反复打断。

自动弹窗选择「至多一次」语义：持久化领用后展示；若恰好在两者之间崩溃，可能不会自动弹出，但成就数据保留，用户随时能主动查看。不要宣称数据库写入与屏幕展示能无条件实现严格的恰好一次。

### 10.3 启用与停用

插件安装和启用相互独立。此前用户要求撤销进度，平台实现不得因此默认重新开启它；交付该插件后，由用户启用或通过一次明确的启用操作开始记录。

启用时一次说明会观察当前打开书籍的页码、可见范围和停留，并在本机保存；它不需要原文读取、网络或本机执行权限。

停用后撤销订阅，清除装饰、footer、地图和弹层，停止计时与写入；数据默认保留以便以后恢复。卸载时「删除插件」和「同时清除记录」是分开的动作。

旧版统计数据可以后续提供一次性迁移，但不能因此授予插件直接读取应用数据库的能力。可用受控的迁移 / 导出过程把既有数据复制到插件命名空间；不把旧业务接口重新变成永久核心 API，也不把旧的人工完成日期冒充逐页证据。

## 11. 数据、错误、更新与恢复

用户从「设置 → 插件」完成从目录加载、导入、启停、查看权限、设置、诊断和卸载；需要选择开发目录或工作区时使用系统文件夹选择器。开发者修改源码需要自行构建时明确显示状态，不擅自执行插件包的安装脚本。

插件安装目录按插件 ID / 版本保存不可变文件，启用状态与数据放在独立位置。建议结构：

```text
userData/
  plugins/packages/<plugin-id>/<version>/...
  plugins/state.json
  plugin-data/<plugin-id>/...
```

私有存储由宿主提供 KV / 集合及序列化的原子提交操作，支持 schemaVersion、revision / compare-and-set 和适量索引；需要原子更新页面及汇总时，由同一事务提交。跨进程不接受任意函数或 SQL。不同窗口的陈旧写入不能覆盖较新的记录。

插件设置先支持全局和按书籍覆盖两个范围，用 schema 校验后生成表单，复用主题系统已有的基础控件，但保持独立数据命名空间。设置变更以事件通知插件，未知版本或无效旧值回退到明确的默认值，不执行清单里的任意配置脚本。

安装包可以采用清单、编译后的 JS / 视图和资源组成的离线归档。导入时检查路径穿越、符号链接、文件 / 解压大小、重复 ID 和版本兼容；不执行 postinstall。发布者签名或商店审核只提供来源 / 分发方面的信息，不能代替运行时边界。

更新采用暂存、校验、停止旧版本、迁移、启用新版本的受控流程。迁移前备份；迁移失败恢复数据和旧代码。不能只回滚 JS 文件，却留下旧版本读不懂的数据结构。新增权限在更新前展示差异，不静默扩大授权。

插件报错显示归属、影响与恢复动作，保持书页可读。计算超时可终止对应 Worker / 视图；连续启动失败进入隔离状态，用户可以重试或回退。每个注册项、端口、订阅、任务和视图都绑定插件 owner，宿主负责统一回收。

提供无需加载第三方插件的安全启动方式和「禁用全部第三方插件后重启」入口，避免用户被坏插件锁在打不开的界面中。用户原有的主题紧急恢复仍保留。

## 12. 与 Agent / 外部执行的关系

统一命令系统可以成为将来 Agent 操作应用的基础，但「用户能在命令框执行」不自动等于「Agent 可以调用」。

Agent 工具需要独立声明输入 / 输出 schema、允许调用者和操作范围。权限由真实调用链传递，不能让模型在参数里自报 source=user；工作区选择、文件写入和外部 Codex 的授权继续走现有机制。

插件的菜单项、提示词、命令说明和远端返回值都不是用户授权。Agent 使用插件能力时，也应显示由哪个插件提供、实际目标与结果。

这部分先预留接口，不把首版扩成任意 shell、任意 Agent 自由调用或未经审核的第三方工具市场。

## 13. 对现有代码的落点

先抽服务，再接界面，不继续把平台能力都堆进 App.tsx：

```text
src/shared/commands.ts
src/shared/plugin-protocol.ts
src/shared/plugin-manifest.ts
src/main/commands/service.ts
src/main/plugins/manager.ts
src/main/plugins/capability-broker.ts
src/main/plugins/storage.ts
src/main/plugins/runtime.ts
src/main/reader/observation.ts
src/main/documents/structure.ts
src/preload/workbench.ts
src/preload/plugin.ts
src/renderer/workbench/commands/
src/renderer/workbench/panels/
src/renderer/workbench/contributions/
src/renderer/ui/CommandPalette.tsx
packages/plugin-api/
packages/plugin-ui/
plugins/reading-progress/
```

这些是建议边界，不要求一次创建全部空目录。现有主题服务、位置恢复、OCR 和 Agent 服务通过适配器接入，保留正在工作的存储格式与行为。App.tsx 逐步消费服务状态和挂载点，不能让插件 import 它的内部方法或 React state。

## 14. 分阶段交付与验收

| 阶段 | 可使用的结果 | 必须验收 |
| --- | --- | --- |
| A：命令内核与面板 | Ctrl+I 打开，检索并执行设置、主题、笔记、AI、专注、分屏、跳页 | 中文输入法、模糊检索、取消、多步输入、EPUB / 插件视图焦点、窄窗、减少动态效果；原有按钮走同一命令 |
| B：插件平台最小闭环 | 本地安装、启停、清单命令、按需激活、私有存储、设置、一个原生挂载点与自定义面板 | 权限真正阻断、IPC 身份、停用完全回收、错误隔离、版本不兼容提示；不是只有插件列表而不能做事 |
| C：阅读器公共接口 | 身份 / 定位、可见性观察、稳定分段、书库与 reader 挂载点 | PDF / EPUB、双栏去重、快速切书、背景 / 模态 / 命令框遮挡、无订阅不采样；接口能服务第二种插件 |
| D：完整阅读进度插件 | 旧版逐页标记、书库进度、地图和成就均作为可选插件工作 | 不改核心即可更换判定策略；全部五项旧需求通过；停用没有 UI、计时和写入；重启和迁移不串书 |
| E：开发者与分发体验 | SDK 类型、模板、开发目录重载、测试工具、升级回退、插件诊断 | 示例插件与第一方插件都只使用公开 SDK；开发错误不损坏阅读；安装包校验和数据恢复 |

首个可交付里程碑应覆盖 A + B + C 的必要部分及 D 的纵向切片，而不是先做一个漂亮商店或一组只对第一方插件有效的隐藏接口。E 中本地开发模板和调试日志应提前配套；在线市场、任意原生扩展和跨设备同步后置。

性能目标需要在固定测试机器上验收：预热后的面板打开延迟、约 3000 条命令的本地检索延迟、无插件时额外开销、活跃 / 闲置插件内存、阅读采样 CPU、超过一万单元的地图渲染。先建立基线，再约定 p95 门槛，不把未经实测的数字当作已实现的性能保证。

## 15. 查阅来源

检索日期：2026-11-20。VS Code main 分支源码用于研究设计，不作为书钉的运行依赖；Obsidian 参考其公开 API、文档和示例。

1. VS Code Contribution Points 官方文档源码：`https://raw.githubusercontent.com/microsoft/vscode-docs/main/api/references/contribution-points.md`
2. VS Code Activation Events：`https://code.visualstudio.com/api/references/activation-events.md`
3. VS Code Extension Host：`https://code.visualstudio.com/api/advanced-topics/extension-host`
4. VS Code Extension Runtime Security：`https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security`
5. VS Code Quick Picks UX：`https://code.visualstudio.com/api/ux-guidelines/quick-picks.md`
6. VS Code Web Extensions：`https://code.visualstudio.com/api/extension-guides/web-extensions.md`
7. VS Code command registry：`https://github.com/microsoft/vscode/blob/main/src/vs/platform/commands/common/commands.ts`
8. VS Code command service：`https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/commands/common/commandService.ts`
9. VS Code commands quick access：`https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/quickaccess/browser/commandsQuickAccess.ts`
10. Obsidian API：`https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts`
11. Obsidian sample plugin 源码：`https://raw.githubusercontent.com/obsidianmd/obsidian-sample-plugin/master/src/main.ts`
12. Obsidian Plugin Security：`https://help.obsidian.md/plugin-security`
13. Electron Security：`https://www.electronjs.org/docs/latest/tutorial/security`
