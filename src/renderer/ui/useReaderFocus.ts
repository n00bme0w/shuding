import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReaderFocusState } from '../../shared';

export function useReaderFocus(beforeChange: (enabled: boolean) => void) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actual = useRef(false);
  const pending = useRef(false);
  const revision = useRef(0);
  const before = useRef(beforeChange);
  before.current = beforeChange;
  const apply = useCallback((state: ReaderFocusState) => {
    if (state.enabled === actual.current) return;
    before.current(state.enabled);
    actual.current = state.enabled;
    setEnabled(state.enabled);
  }, []);

  useEffect(() => {
    let disposed = false;
    let receivedEvent = false;
    const unsubscribe = window.shuding?.subscribeReaderFocus?.((state) => {
      receivedEvent = true;
      revision.current += 1;
      if (!disposed) apply(state);
    });
    void window.shuding?.getReaderFocus?.().then((state) => {
      if (!disposed && !receivedEvent) apply(state);
    }).catch(() => {});
    return () => { disposed = true; unsubscribe?.(); };
  }, [apply]);

  const set = useCallback(async (next: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!window.shuding?.setReaderFocus) throw new Error('请重启应用以启用全屏专注模式');
      const requestedAt = revision.current;
      const result = await window.shuding.setReaderFocus(next);
      if (revision.current === requestedAt) apply(result);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '无法切换全屏，请重试');
      return false;
    } finally { pending.current = false; setBusy(false); }
  }, [apply]);

  return { enabled, busy, error, set, clearError: () => setError(null) };
}
