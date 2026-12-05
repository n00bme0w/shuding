export type ToolActivity = { id: number; toolName: string; status: 'running' | 'completed' | 'failed' };
const toolActivityLabels: Record<string, string> = {
  get_anchor_context: '读取原文',
  list_anchor_notes: '查看笔记',
  ensure_book_index: '准备书内索引',
  search_book: '检索本书',
  get_book_outline: '读取章节目录',
  read_book_pages: '读取书籍页段',
  read_book_section: '读取章节原文',
  plan_book_reading: '规划章节覆盖',
  get_book_coverage: '核对阅读覆盖',
  prepare_book_content: '准备本书内容',
  create_auto_anchor: '定位引用',
  propose_note_summary: '整理笔记建议',
  navigate_to_page: '跳转原文',
  create_reading_index: '建立阅读索引'
};

export function ToolActivityDisclosure({ activities, processing, waitingForAnswer }: { activities: ToolActivity[]; processing: boolean; waitingForAnswer: boolean }) {
  const running = processing ? activities.filter((activity) => activity.status === 'running') : [];
  const failed = activities.filter((activity) => activity.status === 'failed');
  const current = running.at(-1);
  const unfinished = !processing && activities.some((activity) => activity.status === 'running');
  const state = current ? 'running' : failed.length ? 'failed' : waitingForAnswer ? 'running' : unfinished ? 'stopped' : 'completed';
  const title = current
    ? `正在${toolActivityLabels[current.toolName] ?? '处理请求'}`
    : failed.length ? `${failed.length} 项操作未完成` : waitingForAnswer ? '正在整理回答' : unfinished ? '处理已停止' : '处理记录';

  // Native disclosure keeps the reader in control: completing an operation
  // never collapses details they opened, or shifts the answer above them.
  return (
    <details className={`conversation-tool-activity ${state}`} aria-label="AI 工具调用记录">
      <summary className="conversation-tool-activity-heading">
        <span className={`tool-activity-mark ${state}`} aria-hidden="true">{state === 'running' ? '◌' : failed.length ? '!' : unfinished ? '–' : '✓'}</span>
        <span className="tool-activity-title" role="status">{title}</span>
        <small>最近 {activities.length} 项</small>
        <span className="tool-activity-disclosure-label" aria-hidden="true"><span className="when-closed">展开</span><span className="when-open">收起</span><span className="tool-activity-chevron">›</span></span>
      </summary>
      <div className="conversation-tool-activity-list">
        {activities.map((activity) => {
          const label = toolActivityLabels[activity.toolName] ?? '处理请求';
          const statusLabel = activity.status === 'running' ? processing ? '进行中' : '未完成' : activity.status === 'completed' ? '完成' : '失败';
          return (
            <span className={`conversation-tool-activity-item ${activity.status === 'running' && !processing ? 'stopped' : activity.status}`} key={activity.id}>
              <span className="tool-activity-mark" aria-hidden="true">{activity.status === 'running' ? '·' : activity.status === 'completed' ? '✓' : '!'}</span>
              <span>{label}</span>
              <small>{statusLabel}</small>
            </span>
          );
        })}
      </div>
    </details>
  );
}
