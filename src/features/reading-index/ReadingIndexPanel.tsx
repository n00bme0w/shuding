import { Icon } from '../../renderer/ui/Icon';
import type { ReadingIndex, ReadingNavigationResult } from '../../shared/reading-index';
import './reading-index.css';

export function readingIndexLabel(entry: Pick<ReadingIndex, 'position'>) {
  const location = entry.position.location;
  return location?.kind === 'epub' ? '第 ' + (location.spineIndex + 1) + ' 节' : '第 ' + entry.position.currentPage + ' 页';
}
export function ReadingIndexPanel({ entries, error, onOpen, onRemove }: {
  entries: ReadingIndex[]; error?: string; onOpen(entry: ReadingIndex): void; onRemove(id: string): void;
}) {
  return <section className="reading-index-panel" aria-label="阅读索引">
    <div className="reading-index-heading"><span>{entries.length} 个位置</span></div>
    {error ? <p role="alert">{error}</p> : null}
    {!entries.length ? <div className="reading-index-empty"><Icon name="link" size={24} /><strong>暂无阅读索引</strong></div> : null}
    <div className="reading-index-list">
      {entries.map(entry => <article className="reading-index-item" key={entry.id} data-index-kind={entry.kind} data-index-id={entry.id}>
        <button className="reading-index-open" type="button" onClick={() => onOpen(entry)} aria-label={'前往' + entry.title}>
          <Icon name={entry.kind === 'return' ? 'back' : 'link'} size={17} />
          <span><strong>{entry.title}</strong>{entry.quote ? <small>{entry.quote}</small> : null}<small>{readingIndexLabel(entry)}</small></span>
        </button>
        <button className="reading-index-delete" type="button" aria-label={'删除索引：' + entry.title} onClick={() => onRemove(entry.id)}><Icon name="trash" size={15} /></button>
      </article>)}
    </div>
  </section>;
}
export function ReadingNavigationNotice({ result, onOpen, onIndexes, onClose }: {
  result: ReadingNavigationResult; onOpen(entry: Pick<ReadingIndex, 'position' | 'quote'>): void; onIndexes(): void; onClose(): void;
}) {
  return <aside className="reading-navigation-notice" aria-label="阅读导航" data-action={result.action}>
    <span role="status">{result.action === 'index' ? '已建立阅读索引' : '已前往' + (result.target ? readingIndexLabel(result.target) : readingIndexLabel({ position: result.destination.position }))}</span>
    {result.action === 'index'
      ? <button type="button" onClick={() => onOpen(result.destination)}>前往原文</button>
      : <button type="button" onClick={() => onOpen(result.origin)}><Icon name="back" size={14} />返回{readingIndexLabel(result.origin)}</button>}
    <button type="button" onClick={onIndexes}>查看索引</button>
    <button type="button" className="reading-navigation-dismiss" aria-label="关闭导航提示" onClick={onClose}><Icon name="close" size={14} /></button>
  </aside>;
}
