# 阅读索引与可直接返回的 AI 导航

日期：2026-12-05。目标是扩展工具能力，解除跳转后必须再发一轮 AI 对话才能回到原位置的限制。应用不匹配固定中文句式。

## 工具契约

| 工具 | 行为 | 保存的位置 |
| --- | --- | --- |
| `navigate_to_page` | 跳转到指定页 / 定义，显示可以直接点击的返回按钮 | 提问时的原阅读位置 |
| `create_reading_index`，`navigate=false`（默认） | 建立索引，不移动视口 | 原位置、目标位置 |
| `create_reading_index`，`navigate=true` | 建立索引并跳转，显示返回按钮 | 原位置、目标位置 |

模型先通过既有检索 / 页段工具确定目标，再调用工具。目标页使用 1-based 物理 PDF 页或 EPUB 内容节；提供 quote 时，主进程重新核对它与该页原文是否匹配。工具返回原位置 / 目标索引 ID 和 `returnWithoutAI: true`，不要求用户为了返回而继续对话。

`create_auto_anchor` 继续只负责对话引用；它不替代阅读索引。阅读索引不创建 PDF 高亮，也不增加笔记或已读进度。

## 用户体验

- 翻页后直接点击提示中的「返回第 N 页」，恢复原页内位置和缩放，不调用 AI。
- 从工具栏链接图标打开「阅读索引」，或按 Ctrl / ⌘ + I 搜索「阅读索引」/ `index` / `bookmarks`。
- 索引保存在书籍下，与 AI 面板、对话历史独立。关闭面板、重开书籍、删除某段对话不会删除这些索引。
- 列表可直接点击目标或原位置，也可删除不再需要的索引。重复定位同一处会复用索引。
- PDF 返回点使用页内相对位置，能适应面板宽度变化；定义导航定位匹配的文本，并避免把页头定义居中后误显示上一页页码。
- EPUB 位置使用现有 href / CFI。保存的 CFI 可直接恢复，目标定义至少定位到对应内容节。

## 实现

- `src/shared/reading-index.ts`：索引和操作结果契约。
- `src/features/reading-index/service.ts`：三种操作的显式语义，原位置与目标成对保存。
- `src/db/repositories/reading-index.ts`：按文档指纹、位置和用途去重，成对写入使用一个事务，删除按书籍约束。
- SQLite migration 14 新增 `readingIndexes`，不改写已有原文、索引块、标注、笔记或阅读位置。
- `src/main/ai/service.ts`：扩展翻页工具、加入阅读索引工具；核对目标来源，使用发问时捕获的 readingPosition.view。
- `src/main/reader/indexes.ts`：保存后通知工作台更新列表。
- `ReadingIndexPanel` / `ReadingNavigationNotice`：独立列表与直接返回操作。
- `useIndexNavigation`：本地导航，不经 AI / API；适配 PDF 页内位置与 EPUB CFI，切书后丢弃过期导航。

## 验证

- 工具单元测试覆盖三种操作、发问时的页内位置、错误页码、伪造引用、跨书视图和已删除会话。
- 原生测试 `npm run test:reading-index:native` 使用生产 Electron / preload / UI / SQLite；覆盖直接返回、只建立索引不跳转、成对去重与事务失败回滚、面板独立操作、重开及新数据库连接恢复、按书删除和窄窗口。
- 测试确认点击索引不增加 AI 消息，也不创建高亮或笔记。
- 现有类型检查、生产构建和阅读器 / 工具 UI / 位置恢复回归同时验证。

本轮结果：100 项单元测试、类型检查、生产构建以及 8 组原生回归通过（阅读索引、应用布局、工具显示、专注 / OCR、位置恢复、EPUB、工作台插件与数据库升级）。
