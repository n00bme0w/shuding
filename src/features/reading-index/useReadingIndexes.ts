import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReadingIndex } from '../../shared/reading-index';

export function useReadingIndexes(bookId: string | undefined) {
  const [state, setState] = useState<{ bookId?: string; entries: ReadingIndex[]; error?: string }>({ entries: [] });
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    if (!bookId || !window.shuding?.listReadingIndexes) { setState({ bookId, entries: [] }); return; }
    try {
      const entries = await window.shuding.listReadingIndexes(bookId);
      if (request === generation.current) setState({ bookId, entries });
    } catch (error) {
      if (request === generation.current) setState({ bookId, entries: [], error: error instanceof Error ? error.message : String(error) });
    }
  }, [bookId]);
  useEffect(() => {
    void refresh();
    const off = window.shuding?.subscribeReadingIndexes?.(changed => { if (changed === bookId) void refresh(); });
    return () => { generation.current++; off?.(); };
  }, [bookId, refresh]);
  const remove = useCallback(async (id: string) => {
    if (!bookId) return;
    try { await window.shuding.removeReadingIndex(bookId, id); await refresh(); }
    catch (error) { setState(current => ({ ...current, error: error instanceof Error ? error.message : String(error) })); }
  }, [bookId, refresh]);
  return { entries: state.bookId === bookId ? state.entries : [], error: state.bookId === bookId ? state.error : undefined, refresh, remove };
}
