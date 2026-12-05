import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { findQuoteOffsets } from '../../renderer/ui/quoteGeometry';
import type { EpubReaderHandle } from '../../renderer/ui/EpubReader';
import type { ReadingIndex } from '../../shared/reading-index';

type Target = Pick<ReadingIndex, 'position' | 'quote'>;
export function useIndexNavigation(input: {
  bookId?: string; pageCount: number; scale: number;
  surface: RefObject<HTMLElement | null>; epub: RefObject<EpubReaderHandle | null>;
  setScale(scale: number): void; setPage(page: number): void;
}) {
  const current = useRef(input); current.current = input;
  const [pending, setPending] = useState<Target | null>(null), [error, setError] = useState<string>();
  const navigate = useCallback((target: Target) => {
    const view = current.current;
    if (target.position.documentFingerprint !== view.bookId) return;
    setError(undefined);
    if (target.position.location?.kind !== 'epub') {
      if (target.position.currentPage > view.pageCount) { setError('索引页码已不可用'); return; }
      view.setScale(target.position.scale); view.setPage(target.position.currentPage);
    }
    setPending(target);
  }, []);
  useEffect(() => { setPending(null); setError(undefined); }, [input.bookId]);
  useEffect(() => {
    if (!pending || pending.position.documentFingerprint !== input.bookId) return;
    let cancelled = false, timer: ReturnType<typeof setTimeout>, highlighted: HTMLElement | undefined;
    const view = pending.position;
    if (view.location?.kind === 'epub') {
      void input.epub.current?.navigateLocation(view.location).then(() => { if (!cancelled) setPending(null); }).catch(error => { if (!cancelled) { setError(String(error)); setPending(null); } });
      return () => { cancelled = true; };
    }
    const apply = (attempt = 0) => {
      if (cancelled) return;
      const surface = input.surface.current, root = surface?.querySelector<HTMLElement>('.main-pane') ?? surface;
      const frame = root?.querySelector<HTMLElement>('.page-frame[data-page-index="' + (view.currentPage - 1) + '"]');
      if (!root || !frame || !frame.offsetHeight) {
        if (attempt < 15) { timer = setTimeout(() => apply(attempt + 1), 100); return; }
        setError('无法定位索引，请重试'); setPending(null); return;
      }
      const offset = view.location?.kind === 'pdf' ? view.location.pageOffset ?? view.pageOffset ?? 0 : view.pageOffset ?? 0;
      root.scrollTo({ top: Math.max(0, root.scrollTop + frame.getBoundingClientRect().top - root.getBoundingClientRect().top + offset * frame.offsetHeight), behavior: 'auto' });
      if (pending.quote) {
        const spans = Array.from(frame.querySelectorAll<HTMLElement>('.text-layer span'));
        const matched = findQuoteOffsets(spans.map(span => span.textContent ?? ''), pending.quote);
        if (!matched && attempt < 15) { timer = setTimeout(() => apply(attempt + 1), 100); return; }
        if (matched) {
          highlighted = spans[matched.start.chunkIndex];
          const pageTop = root.scrollTop + frame.getBoundingClientRect().top - root.getBoundingClientRect().top;
          const quoteTop = root.scrollTop + highlighted.getBoundingClientRect().top - root.getBoundingClientRect().top;
          root.scrollTo({ top: Math.max(pageTop, quoteTop - root.clientHeight * .3), behavior: 'auto' });
          highlighted.classList.add('ai-navigation-target');
        }
      }
      timer = setTimeout(() => { highlighted?.classList.remove('ai-navigation-target'); if (!cancelled) setPending(null); }, highlighted ? 2200 : 50);
    };
    timer = setTimeout(apply, 30);
    return () => { cancelled = true; clearTimeout(timer); highlighted?.classList.remove('ai-navigation-target'); };
  }, [pending, input.bookId, input.scale, input.pageCount, input.surface, input.epub]);
  return { navigate, error, clearError: () => setError(undefined) };
}
