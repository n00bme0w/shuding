import { validateReadingState, type ReadingState, type SaveReadingStateInput } from '../../shared';

// Stage changes immediately in main, coalesce SQLite writes, and flush on close.
// Each pending entry owns its book key; switching books never reuses a DOM getter.
export function createReadingStateWriter(save: (input: SaveReadingStateInput) => ReadingState, onError: (owner: number, error: Error) => void = () => {}, delay = 400) {
  const pending = new Map<string, { owner: number; input: SaveReadingStateInput; timer: ReturnType<typeof setTimeout> | undefined }>();
  const flush = (owner?: number, fingerprint?: string) => {
    for (const [key, entry] of pending) {
      if ((owner !== undefined && entry.owner !== owner) || (fingerprint && entry.input.documentFingerprint !== fingerprint)) continue;
      clearTimeout(entry.timer);
      entry.timer = undefined;
      try { save(entry.input); pending.delete(key); }
      catch (failure) { onError(entry.owner, failure instanceof Error ? failure : new Error(String(failure))); }
    }
  };
  return {
    stage(owner: number, input: SaveReadingStateInput) {
      const state = validateReadingState(input);
      const key = `${owner}:${state.documentFingerprint}`;
      const existing = pending.get(key);
      if (existing?.timer) { existing.input = state; return; }
      const timer = setTimeout(() => flush(owner, state.documentFingerprint), delay);
      timer.unref?.();
      pending.set(key, { owner, input: state, timer });
    },
    save(owner: number, input: SaveReadingStateInput) {
      const state = validateReadingState(input);
      const key = `${owner}:${state.documentFingerprint}`;
      // A synchronous save supersedes this owner's older staged position.
      const result = save(state);
      clearTimeout(pending.get(key)?.timer);
      pending.delete(key);
      return result;
    },
    flush
  };
}
