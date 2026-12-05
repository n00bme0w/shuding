export type VoiceEvent = { type: 'partial' | 'commit' | 'final'; text: string };
export interface VoiceEngine {
  start(listener: (event: VoiceEvent) => void): Promise<void>;
  push(audio: ArrayBuffer): void;
  stop(): void;
  reset?(): void;
}
/** A single shared model, with an explicit owner through the final transcript. */
export class VoiceSessionService {
  private disposed = false;
  private active: { ownerId: number; emit(event: VoiceEvent): void; starting: boolean; finishing: boolean; timer?: ReturnType<typeof setTimeout> } | undefined;
  constructor(private engine: VoiceEngine) {}
  async start(ownerId: number, emit: (event: VoiceEvent) => void) {
    if (this.disposed) throw new Error('语音服务已关闭');
    if (this.active) throw new Error(this.active.ownerId === ownerId ? '上一次语音正在结束，请稍后再试' : '另一窗口正在使用麦克风');
    const lease = { ownerId, emit, starting: true, finishing: false }; this.active = lease;
    try {
      await this.engine.start(event => {
        if (this.active !== lease) return;
        lease.emit(event);
        if (event.type === 'final') this.release(lease);
      });
      lease.starting = false;
      if (this.disposed) { this.engine.reset?.(); return; }
      if (this.active === lease && lease.finishing) this.finish(lease);
    } catch (error) { if (this.active === lease) this.release(lease); throw error; }
  }
  push(ownerId: number, audio: ArrayBuffer) {
    if (this.active?.ownerId !== ownerId || this.active.finishing) throw new Error('语音会话不属于当前窗口');
    this.engine.push(audio);
  }
  stop(ownerId: number) {
    const lease = this.active; if (!lease || lease.ownerId !== ownerId) return;
    if (lease.finishing) return;
    lease.finishing = true;
    if (!lease.starting) this.finish(lease);
  }
  private finish(lease: NonNullable<VoiceSessionService['active']>) {
    lease.timer = setTimeout(() => { this.engine.reset?.(); this.release(lease); }, 5000);
    try { this.engine.stop(); } catch (error) { this.release(lease); throw error; }
  }
  closeOwner(ownerId: number) { if (this.active?.ownerId === ownerId) { this.active.emit = () => {}; try { this.stop(ownerId); } catch {} } }
  private release(lease: NonNullable<VoiceSessionService['active']>) { clearTimeout(lease.timer); if (this.active === lease) this.active = undefined; }
  dispose() { this.disposed = true; if (this.active) { try { this.engine.stop(); } catch {} this.release(this.active); } }
}
