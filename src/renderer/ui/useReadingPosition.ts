import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReadingState, SaveReadingStateInput } from '../../shared';

export function useReadingPosition(fingerprint: string | undefined, source: ArrayBuffer | undefined) {
  const session = useMemo(() => ({ fingerprint, disposed: false, loaded: false, loadVersion: 0, pending: null as SaveReadingStateInput | null, signature: '' }), [fingerprint, source]);
  const current = useRef(session); current.current = session;
  const [snapshot, setSnapshot] = useState<{ session: typeof session; initial: ReadingState | null; loaded: boolean }>({ session, initial: null, loaded: false });
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const valid = useCallback(() => !session.disposed && current.current === session, [session]);
  const flush = useCallback(async () => {
    const input = session.pending;
    if (!input) { if (valid()) setError(null); return; }
    try {
      await window.shuding.saveReadingState(input);
      if (session.pending === input) session.pending = null;
      if (valid()) setError(null);
    } catch (failure) {
      if (valid()) setError(failure instanceof Error ? failure.message : '阅读位置未能保存');
      throw failure;
    }
  }, [session, valid]);

  useEffect(() => {
    session.disposed = false;
    const version = ++session.loadVersion;
    setError(null);
    if (fingerprint && window.shuding) {
      void window.shuding.getReadingState(fingerprint).then(state => {
        if (!valid() || version !== session.loadVersion) return;
        session.loaded = true;
        setSnapshot({ session, initial: state, loaded: true });
      }).catch(failure => { if (valid() && version === session.loadVersion) setError(failure instanceof Error ? failure.message : '无法读取阅读位置'); });
    }
    const unsubscribe = window.shuding?.subscribeReadingErrors?.(message => { if (valid()) setError(message); });
    const onLeave = () => { void flush().catch(() => {}); };
    const onVisibility = () => { if (document.visibilityState === 'hidden') onLeave(); };
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('blur', onLeave);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      session.disposed = true;
      void flush().catch(() => {});
      unsubscribe?.();
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('blur', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session, fingerprint, valid, flush, reload]);

  const stage = useCallback((input: SaveReadingStateInput) => {
    if (!valid() || !session.loaded || input.documentFingerprint !== session.fingerprint) return;
    const signature = JSON.stringify(input);
    if (signature === session.signature) return;
    session.signature = signature; session.pending = input;
    if (window.shuding.stageReadingState) window.shuding.stageReadingState(input);
    else void flush().catch(() => {});
  }, [session, valid, flush]);
  const active = snapshot.session === session;
  return { initial: active ? snapshot.initial : null, loaded: active && snapshot.loaded, error, stage, flush, current: () => session.pending ?? (active ? snapshot.initial : null), retry: () => session.loaded ? flush().catch(() => {}) : setReload(value => value + 1) };
}
