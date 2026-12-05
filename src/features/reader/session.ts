import { ObservableState } from '../../platform/lifecycle/scope';
import type { ReaderObservation, ReaderSession, ReaderStructure, ReaderTarget } from '../../../packages/plugin-api';

export interface ReaderAdapter {
  session(): ReaderSession | null;
  structure(): Promise<ReaderStructure | null>;
  navigate(target: ReaderTarget): Promise<void>;
  observe(): ReaderObservation;
}

/** One current adapter per workbench. Observation sampling exists only with subscribers. */
export class ReaderSessionService {
  readonly state = new ObservableState<ReaderSession | null>(null);
  private adapter: ReaderAdapter | undefined;
  private listeners = new Set<(event: ReaderObservation) => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
  bind(adapter: ReaderAdapter) {
    this.adapter = adapter; this.refresh();
    return () => { if (this.adapter === adapter) { this.adapter = undefined; this.state.set(null); this.emit(); } };
  }
  refresh() { this.state.set(this.adapter?.session() ?? null); }
  getStructure() { return this.adapter?.structure() ?? Promise.resolve(null); }
  async navigate(target: ReaderTarget) {
    if (!this.adapter || this.adapter.session()?.sessionId !== target.sessionId) throw new Error('阅读会话已切换');
    if (!Number.isInteger(target.unit) || target.unit < 0) throw new Error('无效的阅读位置');
    await this.adapter.navigate(target);
  }
  subscribe(listener: (event: ReaderObservation) => void) {
    this.listeners.add(listener);
    if (!this.timer) this.timer = setInterval(() => this.emit(), 1000);
    listener(this.snapshot());
    return () => { this.listeners.delete(listener); if (!this.listeners.size) { clearInterval(this.timer); this.timer = undefined; } };
  }
  private snapshot(): ReaderObservation { return this.adapter?.observe() ?? { session: null, timestamp: Date.now(), active: false, regions: [] }; }
  private emit() { const value = this.snapshot(); for (const listener of this.listeners) listener(value); }
  dispose() { clearInterval(this.timer); this.timer = undefined; this.listeners.clear(); this.adapter = undefined; }
}
