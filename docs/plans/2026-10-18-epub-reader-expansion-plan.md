# EPUB 阅读器扩展规划日志

> 状态：规划中
>
> 目标版本：0.2.x（EPUB 阅读能力）
>
> 适用范围：在现有 PDF 阅读器、自动翻书、AI 问答、高亮、笔记和本地索引能力上，加入 EPUB，并让两种格式共享一套阅读工作流和界面操作习惯。

## 1. 背景与目标

当前项目已经有一套完整的 PDF 阅读链路：

- Electron 主进程负责打开文件、记录最近文档、持久化阅读位置和 SQLite 数据。
- renderer 使用 PDF.js 连续渲染页面，负责缩放、页面跳转、文本选择和高亮几何定位。
- AI 对话以文档指纹和阅读上下文为边界，支持流式回答、自动抓取上下文、跳回原文和保存笔记。
- 全书检索以 `pageIndex + chunkIndex` 作为来源位置。

EPUB 的内容模型与 PDF 不同：它是一个 ZIP 容器，内部由 OPF、spine、导航文档、HTML/XHTML、CSS、字体和图片组成；正文是可重排文本，没有固定页面，也没有 PDF 那样稳定的页面坐标。因此不能把 EPUB 强行伪装成一组 PDF 页面。应在内部建立统一的阅读接口，同时保留格式各自的定位实现。

本次扩展的目标是：

1. 可以打开 `.epub` 文件，解析书籍元数据、章节顺序、目录和正文资源。
2. 阅读、缩放、跳转、自动翻书、文本选择、AI 问答、高亮、笔记、搜索和恢复进度都能使用与 PDF 相同的入口和交互风格。
3. PDF 的既有行为和数据保持兼容，不因为引入 EPUB 而改变现有高亮、会话和阅读状态。
4. 所有与格式有关的差异被收敛在 adapter/locator 层，后续可以加入 CBZ、HTML 或其他格式。
5. 为后续分页、重排、全文索引、同步和导出预留稳定接口。

## 2. 产品原则

### 2.1 同一个阅读工作流

用户不需要先理解文件格式。打开书之后，仍然通过同样的位置使用：

- 左侧最近文档和导入入口；
- 顶部上一处/下一处、进度、缩放、自动翻书；
- 选中文字后出现同样的操作条；
- 右侧标注、笔记和 AI 抽屉；
- `问 AI`、`保存高亮`、`存为笔记`、`跳回原文`；
- `Escape`、`Enter`、`Shift+Enter` 和语音快捷键。

### 2.2 格式差异要被明确表达

PDF 显示“第 12 / 240 页”，EPUB 显示章节标题、章节进度和整书百分比。EPUB 不伪造稳定页码；如果书内存在 `page-list`，可显示出版物页码作为辅助信息，但内部定位仍使用 EPUB locator。

### 2.3 定位优先于视觉坐标

高亮和 AI 上下文必须能够在窗口大小、字体、字号和分页方式变化后恢复。PDF 继续保存页码和归一化矩形；EPUB 保存 CFI/资源路径/文本偏移以及引用文本。两种定位都通过同一个 `ReadingLocation` 接口对外提供。

### 2.4 本地优先和安全解析

EPUB 是压缩包，内容可能包含脚本、外链、恶意路径和超大资源。解析和渲染必须限制在应用内，禁用 EPUB 脚本和外部网络请求，校验 ZIP 路径，限制解压资源大小，并让正文 iframe 与主应用隔离。

## 3. 统一文档模型

### 3.1 文档类型

```ts
export type DocumentKind = 'pdf' | 'epub';

export type DocumentIdentity = {
  id: string;
  fingerprint: string;
  kind: DocumentKind;
  name: string;
  title?: string;
  author?: string;
  language?: string;
};
```

`fingerprint` 仍然使用文件内容 SHA-256，作为阅读状态、会话、索引和标注的稳定归属。文件名变化不应造成新的书籍记录。

### 3.2 阅读位置

```ts
export type PdfLocation = {
  kind: 'pdf';
  pageIndex: number;
  pageOffset?: number;
};

export type EpubLocation = {
  kind: 'epub';
  spineIndex: number;
  href: string;
  cfi?: string;
  startOffset?: number;
  endOffset?: number;
  progression: number; // 当前章节 0..1
  bookProgression: number; // 全书 0..1
};

export type ReadingLocation = PdfLocation | EpubLocation;
```

EPUB 的最小可恢复定位是 `href + 文本偏移`；可生成 EPUB CFI 时优先保存 CFI，CFI 无法生成或失效时使用引用文本和附近内容重新定位。`progression` 仅用于界面显示和恢复近似位置，不能单独作为高亮锚点。

### 3.3 文档适配器

新增 `src/renderer/document/`，对 PDF 和 EPUB 提供同一组能力：

```ts
export type DocumentAdapter = {
  kind: DocumentKind;
  open(input: OpenedDocument): Promise<OpenDocumentResult>;
  close(): Promise<void>;
  getMetadata(): DocumentMetadata;
  getNavigation(): Promise<NavigationEntry[]>;
  getLocation(): ReadingLocation;
  goTo(location: ReadingLocation): Promise<void>;
  goPrevious(): Promise<void>;
  goNext(): Promise<void>;
  setScale(scale: number): void;
  getVisibleText(): Promise<VisibleTextBlock[]>;
  getSelection(): Promise<SelectionDraft | undefined>;
  createAnchor(selection: SelectionDraft): AnchorDraft;
  revealAnchor(anchor: Anchor): Promise<void>;
  extractIndexChunks(): AsyncGenerator<DocumentChunkInput>;
};
```

PDF adapter 负责把当前的 PDF.js 逻辑逐步搬入接口，不改变现有渲染结果。EPUB adapter 负责 spine、章节 iframe、重排分页、CFI 和 DOM 选区。App 只调用 adapter，不直接判断 `pdf` 或 `epub` 的渲染细节。

### 3.4 统一来源锚点

```ts
export type AnchorLocator =
  | { kind: 'pdf'; pageIndex: number; pageRect: Rect; normalizedRect: Rect; normalizedRects?: Rect[] }
  | { kind: 'epub'; href: string; cfi?: string; startOffset?: number; endOffset?: number; textQuote: TextQuoteSelector };

export type TextQuoteSelector = {
  exact: string;
  prefix?: string;
  suffix?: string;
};
```

现有 PDF `Anchor` 字段继续保留以兼容历史数据；新增 `locatorJson` 或等价字段保存统一定位信息。读取旧 PDF 数据时由 `pageIndex/pageRect/normalizedRect` 组装 PDF locator。

## 4. EPUB 解析与渲染方案

### 4.1 解析阶段

建议采用“成熟 EPUB 渲染库 + 项目自有 adapter”的方式，先做技术验证再锁定依赖。候选是 `epubjs`（包含 spine、CFI、分页和目录处理）；如果它在 Electron 38/React 19 下无法满足选区和安全隔离要求，再采用 ZIP 读取库加自有 XHTML 渲染器。

无论最终选型如何，解析阶段都必须完成：

1. 定位并读取 `META-INF/container.xml`。
2. 读取 OPF，解析 metadata、manifest、spine、guide 和 `page-list`。
3. 解析 NCX 或 EPUB 3 navigation document，生成统一的 `NavigationEntry`。
4. 将相对 href、fragment、图片、字体和样式表解析为受控资源 URL。
5. 对 ZIP 条目做路径规范化，拒绝 `../`、绝对路径和超出资源大小限制的条目。
6. 删除或拒绝 `<script>`、事件属性、外部 `http(s)` 资源和危险 CSS；保留排版所需的本地图片、字体和样式。
7. 把每个 spine item 的纯文本和段落边界交给索引器，保留 `href`、章节序号和文本偏移。

### 4.2 渲染阶段

EPUB 正文使用应用内部的阅读 surface：

- 每个章节在受控 iframe 或 shadow root 中渲染，避免书籍 CSS 污染主应用。
- 默认 reflow 模式；先实现单列连续阅读，后续再加入双页/分页模式。
- 通过容器宽度、字号和行距计算当前章节的虚拟页/视图位置，但不把虚拟页当作永久定位。
- 监听 resize、字体设置和章节切换，重新计算视图并尝试恢复 CFI/文本锚点。
- 书籍内链接拦截为 adapter 的 `goTo`，禁止打开外部窗口。
- 图片、公式和表格溢出时允许横向滚动，不影响主阅读容器的滚动归属。

### 4.3 打开文件与最近文档

主进程的文件过滤器扩展为 `PDF` 和 `EPUB`。`OpenedDocument` 增加 `kind` 或由扩展名和内容探测得到格式；优先检查 ZIP 中是否存在有效 EPUB 容器，扩展名只作为界面提示。

最近文档列表增加格式图标、作者/标题（可用时）和失效状态。旧的 PDF 最近文档记录不迁移路径结构，只在读取时推断 `kind: 'pdf'`。

## 5. 阅读器 UI 与交互

### 5.1 共享工具栏

保留现有 PDF 工具栏位置和按钮样式，抽象成 `ReaderToolbar`：

- 打开、上一处、下一处；
- 当前阅读位置；
- 缩小、缩放比例、放大、适合宽度/重置；
- 自动翻书开始/暂停、速度设置；
- 标注、笔记、AI、设置。

PDF 的缩放范围保持 25%–400%。EPUB 的缩放按钮映射为字号/排版倍率，仍显示百分比，初始值 100%，范围同样为 75%–200% 的实际字号倍率；两者通过 `ScaleModel` 统一，避免 EPUB 出现无意义的页面像素缩放。

### 5.2 位置显示

- PDF：`第 X / Y 页`，保留页码输入框和上一页/下一页。
- EPUB：显示 `章节标题 · 章节进度`，同时显示整书百分比；有出版页码时显示“出版页码”。
- 点击位置区域打开章节/目录跳转器；目录项点击后关闭跳转器并定位到章节起点。
- AI 跳转消息显示“打开第 N 章/某段原文”，不把 EPUB CFI 暴露给用户。

### 5.3 选区操作条

EPUB 选区通过正文 DOM 的 `Range` 获取：

- 生成 exact/prefix/suffix 文本引用和 CFI range；
- 选区操作条沿用 PDF 的“添加高亮、添加笔记、问 AI、复制”；
- 切换字号、窗口大小或章节重新渲染后，根据 CFI 和 text quote 恢复选区/高亮；
- 选区跨段落时保留段落边界，清理不可见空白但不改动 exact 原文。

### 5.4 右侧抽屉

沿用现有可调整宽度的 in-flow drawer：

- 标注抽屉列出 PDF 几何高亮和 EPUB 文本高亮；
- 笔记抽屉显示来源章节/页码和可点击的“跳回原文”；
- AI 抽屉继续使用“对话/会话”两个视图；
- EPUB 引用显示章节标题、整书进度和短引文，PDF 继续显示页码；
- AI 消息、上下文锚点、保存笔记流程不分格式。

## 6. 自动翻书设计

### 6.1 统一控制器

新增 `src/renderer/reader/autoAdvance.ts`，只接受 adapter 的抽象操作：

```ts
export type AutoAdvanceController = {
  start(): void;
  pause(reason?: AutoAdvancePauseReason): void;
  stop(): void;
  setIntervalMs(value: number): void;
};
```

PDF 的一步是下一页；EPUB 的一步是下一虚拟视图或下一章节。adapter 负责判断边界和执行滚动，控制器只负责计时、暂停和恢复。

### 6.2 默认行为

- 速度提供慢/中/快和自定义秒数；默认值沿用 PDF 当前体验。
- 用户滚轮、拖动滚动条、手动跳转、选择文本、打开目录、打开抽屉时暂时暂停。
- AI 正在流式回答时暂停，回答结束后不自动跳跃。
- 到章节/书末时自动暂停并提示“已读完”；不会循环回到开头，除非用户明确开启循环。
- 应用失去焦点时保留运行状态但降低计时器精度；切回窗口后恢复。
- 阅读状态保存当前位置、自动翻书状态（是否保存运行状态待产品决定，默认不保存运行中状态）。

### 6.3 EPUB 的视图步进

第一阶段使用固定视图高度或“当前 viewport 高度减去安全边距”作为步长，滚动到下一个视图；达到章节底部后进入下一 spine item。后续可根据分页模式加入双页和每章节自适应步进。任何情况下，持久化位置使用 CFI/文本偏移，而不是视图序号。

## 7. AI 问答、上下文和工具接口

### 7.1 上下文类型扩展

将当前 `ConversationReadingContext`、`ConversationAnchor` 和 `ConversationSessionSummary` 的 `pageIndex` 扩展为可选 `location`：

```ts
export type ConversationSourceLocation = {
  documentKind: DocumentKind;
  location: ReadingLocation;
  chapterTitle?: string;
  quote?: string;
};
```

旧数据仍读取 `pageIndex`，在 PDF 文档中转换为 `ReadingLocation`。新的 EPUB 会话不写入虚构的页码。

### 7.2 AI 提供给模型的上下文

EPUB 选区上下文包括：

- 当前书籍标题、作者和章节标题；
- exact quote、selectedSentence、surroundingText；
- `href`、spine 序号和章节/整书进度；
- 可选的附近段落和当前可见文本。

PDF 继续提供页码和当前页文本。模型提示词统一说“来源位置”，避免要求模型猜测 EPUB 页码。

### 7.3 工具和 IPC

保留现有工具名以兼容 PDF，同时新增通用定位能力：

- `navigate_to_location`：接收 `documentFingerprint`、章节/href、CFI 或出版页码，驱动当前 reader 定位。
- `search_book`：结果返回 `DocumentSourceLocation`，PDF 显示页码，EPUB 显示章节和进度。
- `create_auto_anchor`：生成统一 `ConversationAnchor`，不直接创建永久高亮。
- `get_anchor_context`：根据 locator 读取正文，定位失败时使用 quote fallback 并返回明确状态。

已有 `navigate_to_page` 可以保留为 PDF 兼容别名，由服务层转换到 `navigate_to_location`。

### 7.4 保存为笔记

`conversation:save-note` 的输入从固定 `pageIndex` 扩展为 `AnchorDraft` 的格式无关 locator：

- PDF：沿用页内矩形和归一化矩形；
- EPUB：保存 CFI range、文本引用和章节 href；
- UI 始终显示“保存到第 X 页/第 Y 章的原文处”。

## 8. 高亮、笔记和数据层

### 8.1 数据库迁移

新增一次可回滚的 schema migration，建议包含：

1. `recentDocuments.kind`、`title`、`author`、`language`。
2. `anchors.documentKind`、`locatorJson`；旧 PDF 行按旧字段回填 locator。
3. `conversations.contextJson/sourceJson` 继续使用 JSON，但读取器接受旧 `pageIndex` 和新 `location` 两种结构。
4. `readingStates.locationJson`、`documentKind`、`progression`；旧 PDF 行继续使用 `currentPage` 和 `scrollTop`。
5. `documentChunks` 增加 `locationJson`、`sectionTitle`，原有 `pageIndex` 对 PDF 保留，对 EPUB 允许为空。

不要把 EPUB CFI 拆成大量固定列；locator 结构需要随着 EPUB 实现演进，JSON 是兼容性更好的边界。数据库层提供类型安全的 encode/decode 函数，拒绝无效 locator，不把任意 JSON 直接交给 renderer。

### 8.2 高亮恢复策略

EPUB 高亮恢复按以下顺序：

1. CFI range 在当前 spine item 中仍有效；
2. `href + startOffset/endOffset` 有效；
3. 使用 exact + prefix + suffix 在章节文本中查找唯一匹配；
4. 多个匹配时选择与保存章节位置最接近的一处，并在 UI 标记“定位近似”；
5. 找不到时保留高亮记录和原文，允许用户重新定位或删除。

### 8.3 EPUB 内容更新

同一文件内容改变会产生新的 fingerprint，旧标注不自动合并。后续可增加“内容版本相似度迁移”工具，但不放入第一阶段，避免错误地把高亮贴到错误段落。

## 9. 全文索引与搜索

索引器改为 adapter 驱动的异步 chunk 流：

- PDF chunk：`pageIndex + chunkIndex + text`；
- EPUB chunk：`spineIndex + href + sectionTitle + characterOffset + text`。

搜索结果统一为：

```ts
export type DocumentSearchResult = {
  id: string;
  documentFingerprint: string;
  text: string;
  score: number;
  location: ReadingLocation;
  sectionTitle?: string;
};
```

SQLite FTS 表可继续复用，向量服务的输入仍是纯文本；来源定位放在 metadata。索引过程显示“正在提取第 N 章”，允许取消，失败后保留 `missing`/`declined` 状态，不阻塞基本阅读和 AI 对话。

## 10. IPC 与主进程边界

建议将打开和元数据接口调整为：

```ts
openDocument(path?: string): Promise<OpenedDocument | null>;
getDocumentMetadata(fingerprint: string): Promise<DocumentMetadata>;
getReadingState(fingerprint: string): Promise<ReadingState | null>;
saveReadingState(input: SaveReadingStateInput): Promise<ReadingState>;
```

EPUB 解压和内容解析优先在 renderer adapter 中完成，以便使用 DOMParser 和现有渲染环境；主进程只负责安全读取文件、计算 fingerprint、记录最近文档和数据库访问。如果最终选用只支持 Node 的 ZIP 解析器，再把“读取指定资源”的受限 IPC 暴露为：

```ts
readDocumentResource(input: { fingerprint: string; path: string }): Promise<ArrayBuffer>;
```

禁止暴露任意文件读取接口，且必须校验资源路径属于当前 EPUB。

## 11. 建议的代码结构

```text
src/
  shared/
    document-models.ts       # DocumentKind, ReadingLocation, AnchorLocator
    models.ts                # 兼容现有 API 的共享类型
  main/
    documents/
      open.ts                # 文件探测、fingerprint、最近文档
      epub-resource.ts       # 可选：受限资源读取
  renderer/
    document/
      types.ts               # DocumentAdapter 接口
      pdfAdapter.ts          # 从 App.tsx 迁出的 PDF 行为
      epubAdapter.ts         # OPF/spine/CFI/DOM 渲染
      epub-sanitize.ts       # HTML/CSS/资源安全处理
    reader/
      ReaderShell.tsx
      ReaderToolbar.tsx
      autoAdvance.ts
      location.ts
      selection.ts
    ui/
      App.tsx                # 组装 adapter 和现有抽屉
```

第一阶段可以在现有 `App.tsx` 内以小步迁移实现，但每个新接口必须先独立定义，避免继续把 PDF 分支直接复制到 EPUB 分支。

## 12. 分阶段实施

### Phase 0：可行性验证（1–2 天）

- 选取含图片、目录、脚注、表格、中文和字体的真实 EPUB 样本。
- 验证候选渲染库在 Electron 38、sandbox 配置和 React 19 下的加载、选区、CFI、章节跳转和资源隔离。
- 验证 `Range`、CFI 和文本 quote 在改变窗口尺寸/字体后能恢复。
- 输出依赖决策、已知限制和最小 demo；不修改现有 PDF 代码。

验收：能够打开样本，显示目录和正文，禁止脚本/外链，选区能输出稳定 locator。

### Phase 1：统一模型和打开流程（2–3 天）

- 增加 `DocumentKind`、`ReadingLocation`、`AnchorLocator` 和 adapter 接口。
- 扩展文件过滤、内容探测、最近文档和 `OpenedDocument`。
- 将 PDF 现有打开/关闭/状态恢复包装为 PDF adapter。
- 完成数据库 migration 和旧数据兼容测试。

验收：PDF 所有既有功能通过，打开 EPUB 能展示 metadata 和目录，重启后能识别两种格式。

### Phase 2：EPUB 阅读和位置恢复（3–5 天）

- 实现 OPF/spine/nav 解析、资源 URL、HTML/CSS 安全清理。
- 实现章节渲染、连续滚动、目录跳转、上一处/下一处、字号倍率。
- 实现 `EpubLocation`、CFI/quote fallback 和阅读状态持久化。
- 把工具栏和位置显示改为 adapter 驱动。

验收：可阅读完整样本，改变窗口和字号后仍能恢复到相近位置；目录、书内链接和返回操作正常。

### Phase 3：自动翻书和选区工作流（2–4 天）

- 抽出统一自动翻书控制器。
- EPUB 实现视图步进、章节边界、暂停条件和速度设置。
- 实现选区操作条、复制、临时引用和 EPUB 高亮渲染。

验收：PDF 自动翻书行为无回归；EPUB 可自动滚动到章节末并自然进入下一章；用户操作会暂停自动翻书。

### Phase 4：高亮、笔记和 AI（3–5 天）

- 将对话上下文和来源锚点改为通用 locator。
- 扩展全文 chunk、搜索结果和 `navigate_to_location`。
- 让保存笔记、跳回原文、会话列表和上下文锚点同时支持 PDF/EPUB。
- 增加 EPUB 选区/高亮恢复和失效提示。

验收：对 EPUB 选区提问，连续追问，AI 搜索并跳转到章节，回答保存为笔记后能从笔记抽屉跳回原文。

### Phase 5：质量、性能和发布（2–3 天）

- 长书（1000+ spine item）、大图片、复杂 CSS、字体和损坏 EPUB 测试。
- 限制内存：只保留当前和相邻章节，及时释放 iframe/资源 URL。
- 完成 README、中英文使用说明、故障排查和数据迁移说明。
- 增加构建、类型检查、单元测试和 Electron UI smoke test。

验收：`npm run typecheck`、`npm run build`、`npm test` 和 UI 测试通过；打开失败时显示可理解错误，PDF 功能无回归。

## 13. 测试计划

### 单元测试

- EPUB container/OPF/manifest/spine/nav 解析。
- href、fragment 和资源路径规范化。
- HTML/CSS 清理规则和脚本/外链拦截。
- CFI/文本 quote 生成、解析、恢复和多匹配选择。
- `ReadingLocation` 编解码和旧 PDF 数据迁移。
- 自动翻书计时器、边界、暂停和恢复。
- PDF/EPUB 搜索结果 locator 的序列化。

### 集成测试

- 打开 PDF/EPUB、最近文档和 fingerprint 去重。
- 保存/恢复两种格式的阅读位置。
- 选区 → 问 AI → 追加问题 → 保存笔记 → 跳回原文。
- 章节切换时 AI 上下文仍绑定正确的书籍和位置。
- 删除高亮不删除 AI 会话，删除会话不删除高亮/笔记。
- 索引拒绝、索引服务不可用和索引中断时仍可正常阅读。

### 手工验收样本

至少准备以下 EPUB：

1. 中文纯文本小说；
2. 英文技术书，含目录、脚注、代码和表格；
3. 含图片和自定义字体的图文书；
4. 含 MathML/SVG 的教材；
5. 大体积长书；
6. 损坏 manifest、缺少目录或包含脚本/外链的安全测试文件。

## 14. 风险和处理方式

| 风险 | 影响 | 处理 |
| --- | --- | --- |
| EPUB 没有固定页码 | AI 引用和 UI 难以复用 PDF 页码 | 统一使用 locator；界面显示章节和百分比 |
| CFI 在重排后失效 | 高亮/笔记无法回到原文 | CFI + offset + exact/prefix/suffix 多级 fallback |
| 书籍 CSS 污染应用 | 布局破坏或脚本执行 | iframe/shadow root、严格清理、禁用脚本和外链 |
| 复杂字体/图片占用内存 | 长书卡顿或崩溃 | 相邻章节缓存、资源上限、释放 object URL |
| renderer 与主进程资源边界复杂 | 安全和实现成本上升 | 优先在受控 renderer 解析；必要 IPC 只允许 fingerprint 内资源 |
| EPUB 内容版本变化 | 旧高亮位置错误 | fingerprint 变化即新版本；首期不自动迁移 |
| 现有模型字段被破坏 | PDF 会话/标注回归 | 迁移只新增字段；保留旧字段和兼容 decode 测试 |
| AI 工具只理解页码 | EPUB 无法跳转 | 新增通用 `navigate_to_location`，保留 PDF 别名 |

## 15. 交付清单

- [ ] 文档探测和 EPUB 文件打开
- [ ] metadata、目录、spine 和章节导航
- [ ] 安全资源解析和脚本/外链隔离
- [ ] 统一 `DocumentAdapter` 和 `ReadingLocation`
- [ ] EPUB 连续阅读、字号倍率和进度恢复
- [ ] 统一自动翻书控制器
- [ ] EPUB 选区、复制、临时上下文
- [ ] EPUB 高亮、笔记和跳回原文
- [ ] 通用 AI 上下文、搜索结果和导航工具
- [ ] 数据库 migration 与旧 PDF 数据兼容
- [ ] 长书、损坏书和安全样本测试
- [ ] 中英文 README、设置说明和故障排查
- [ ] typecheck、build、test、UI smoke test

## 16. 第一批实施任务建议

按以下顺序开始编码，避免一开始改动 AI 和高亮的大量业务逻辑：

1. 新增 `src/shared/document-models.ts`，先定义并测试格式无关类型。
2. 新增 `DocumentAdapter`，把当前 PDF 页面跳转和阅读状态包装起来。
3. 加入 EPUB 解析 spike，只实现打开、metadata、目录和一个章节渲染。
4. 将 `App.tsx` 中的打开文档、位置显示和工具栏改为调用 adapter。
5. 增加阅读状态 migration，再实现 EPUB CFI/quote 恢复。
6. 抽出自动翻书控制器，先让 PDF 通过测试，再接入 EPUB。
7. 实现 EPUB selection/highlight，最后扩展 AI locator 和全文索引。

这样可以在每个阶段都保留一个可运行的 PDF 阅读器，任何 EPUB 实验失败也不会污染现有生产链路。
