export type Disposable = { dispose(): void };
export type Cleanup = Disposable | (() => void);

export class DisposableScope implements Disposable {
  private cleanups = new Set<() => void>();
  private ended = false;
  readonly abortController = new AbortController();
  get signal() { return this.abortController.signal; }
  add<T extends Cleanup>(value: T): T {
    const cleanup: () => void = typeof value === 'function' ? value as () => void : () => value.dispose();
    if (this.ended) cleanup(); else this.cleanups.add(cleanup);
    return value;
  }
  dispose() {
    if (this.ended) return;
    this.ended = true; this.abortController.abort();
    const errors: unknown[] = [];
    for (const cleanup of [...this.cleanups].reverse()) { try { cleanup(); } catch (e) { errors.push(e); } }
    this.cleanups.clear();
    if (errors.length) console.error('Resource cleanup failed', errors);
  }
}

export class ObservableState<T> {
  private listeners = new Set<() => void>();
  constructor(private value: T) {}
  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  set(value: T) { if (Object.is(value, this.value)) return; this.value = value; for (const listener of this.listeners) listener(); }
  update(update: Partial<T>) { this.set({ ...this.value, ...update }); }
}
