import { useEffect, useState } from 'react';
import type { KnowledgeStatus } from '../../shared/knowledge';
import { Icon } from '../../renderer/ui/Icon';
import './knowledge.css';

export function BookKnowledgeStatus({ bookId, pageCount, kind = 'pdf' }: { bookId: string; pageCount: number; kind?: 'pdf' | 'epub' }) {
  const [status, setStatus] = useState<KnowledgeStatus | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true; setStatus(null); setError('');
    void window.shuding.getKnowledgeStatus(bookId).then(value => { if (live) setStatus(value); }).catch(failure => { if (live) setError(String(failure)); });
    const off = window.shuding.subscribeKnowledgeStatus(value => { if (live && value.bookId === bookId) setStatus(value); });
    return () => { live = false; off(); };
  }, [bookId]);
  async function action(pause = false) {
    setBusy(true); setError('');
    try { setStatus(await (pause ? window.shuding.pauseBookKnowledge(bookId) : window.shuding.prepareBookKnowledge(bookId))); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }
  const total = status?.total || pageCount, prepared = status?.prepared ?? 0, running = status?.state === 'running', unit = kind === 'epub' ? '节' : '页';
  const embedding = running && status?.phase === 'embedding';
  const heading = embedding ? '正在准备语义检索' : running ? '正在准备本书内容' : prepared === total && total ? '本书内容已就绪' : status?.state === 'paused' ? '本书准备已暂停' : '准备本书内容';
  return <details className='book-knowledge-status' data-knowledge-state={status?.state ?? 'idle'}>
    <summary><Icon name='scan' size={15} /><span>{heading}</span><small>{total ? prepared + ' / ' + total + ' ' + unit : '按需读取'}</small><span className='knowledge-expand' aria-hidden='true'>⌄</span></summary>
    <div className='knowledge-details'>
      {running ? <div className='knowledge-stage' role='status'>{embedding ? '关键词检索已可用，正在补充语义索引' : status?.pageIndex !== undefined ? '正在读取第 ' + (status.pageIndex + 1) + ' ' + unit : '正在读取文档结构'}</div> : null}
      {running ? <progress max={embedding ? Math.max(1,status?.semantic.total ?? 1) : Math.max(1,total)} value={embedding ? status?.semantic.indexed ?? 0 : prepared} aria-label={heading} /> : null}
      <div className='knowledge-capabilities'><span>{prepared ? '已准备内容可直接读取与检索' : '按需读取，或准备全书'}</span><span>{status?.semantic.state === 'ready' ? '语义检索可用' : status?.semantic.state === 'partial' ? '部分语义索引可用' : '使用本地关键词检索'}</span></div>
      {status?.failedPages.length ? <p role='alert'>第 {status.failedPages.map(index => index + 1).join('、')} {unit}尚未完成，继续准备会重试。</p> : null}
      {error || status?.error ? <p role='alert'>{error || status?.error}</p> : null}
      {status?.semantic.error ? <small>{status.semantic.error}</small> : null}
      <div className='knowledge-actions'><button type='button' disabled={busy || (!!total && prepared >= total && status?.semantic.state === 'ready' && !running)} onClick={() => void action(running)}>{running ? '暂停' : !!total && prepared >= total && status?.semantic.state === 'ready' ? '已就绪' : prepared ? '继续准备' : '准备全书'}</button><small>保留已完成的内容，切书后继续处理。</small></div>
    </div>
  </details>;
}
