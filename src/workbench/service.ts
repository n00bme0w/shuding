import { ObservableState } from '../platform/lifecycle/scope';
import { CommandService } from '../platform/commands/service';
import { ReaderSessionService } from '../features/reader/session';

export type PanelDefinition = { id: string; title: string; owner: string; icon?: string };
export type SettingsPage = { id: string; title: string; owner: string };
export type QuickPickItem = { id: string; title: string; description?: string; value?: unknown };
export type QuickInputRequest = { id: number; title: string; placeholder?: string; value?: string; items?: QuickPickItem[]; validate?: (value: string) => string; preview?: (item: QuickPickItem) => void; resolve: (value: QuickPickItem | string | undefined) => void };
type WorkbenchState = { panelId: string | null; settingsPage: string | null; paletteOpen: boolean; quickInput: QuickInputRequest | null; panels: PanelDefinition[]; settings: SettingsPage[]; notice: string };

export class WorkbenchService {
  readonly commands = new CommandService();
  readonly reader = new ReaderSessionService();
  readonly state = new ObservableState<WorkbenchState>({ panelId: null, settingsPage: null, paletteOpen: false, quickInput: null, panels: [], settings: [], notice: '' });
  private serial = 0;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private returnFocus: HTMLElement | null = null;
  registerPanel(panel: PanelDefinition) { return this.register('panels', panel); }
  registerSettings(page: SettingsPage) { return this.register('settings', page); }
  private register(key: 'panels' | 'settings', value: PanelDefinition | SettingsPage) {
    if (this.state.getSnapshot()[key].some(p => p.id === value.id)) throw new Error('Duplicate contribution: ' + value.id);
    this.state.update({ [key]: [...this.state.getSnapshot()[key], value] });
    return { dispose: () => {
      const state = this.state.getSnapshot();
      this.state.update({ [key]: state[key].filter(p => p !== value), ...(key === 'panels' && state.panelId === value.id ? { panelId: null } : {}), ...(key === 'settings' && state.settingsPage === value.id ? { settingsPage: null } : {}) });
    } };
  }
  openPanel(id: string) { if (this.state.getSnapshot().panels.some(p => p.id === id)) this.state.update({ panelId: id }); }
  togglePanel(id: string) { this.state.getSnapshot().panelId === id ? this.hidePanel() : this.openPanel(id); }
  hidePanel() { this.state.update({ panelId: null }); }
  openSettings(id = 'appearance') { if (this.state.getSnapshot().settings.some(p => p.id === id)) this.state.update({ settingsPage: id }); }
  closeSettings() { this.state.update({ settingsPage: null }); }
  openPalette() { if (this.state.getSnapshot().paletteOpen || this.state.getSnapshot().quickInput) return; this.returnFocus = document.activeElement as HTMLElement | null; this.state.update({ paletteOpen: true }); }
  closePalette(restoreFocus = true) { this.state.update({ paletteOpen: false }); if (restoreFocus && this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true }); }
  pick(options: Omit<QuickInputRequest, 'id' | 'resolve'>) {
    this.finishInput(undefined);
    return new Promise<QuickPickItem | string | undefined>(resolve => this.state.update({ paletteOpen: false, quickInput: { ...options, id: ++this.serial, resolve } }));
  }
  finishInput(value: QuickPickItem | string | undefined) { const request = this.state.getSnapshot().quickInput; if (!request) return; this.state.update({ quickInput: null }); request.resolve(value); if (value === undefined && this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true }); }
  notify(message: string) { clearTimeout(this.noticeTimer); this.state.update({ notice: message }); this.noticeTimer = setTimeout(() => this.state.update({ notice: '' }), 4500); }
  async run(id: string, args?: unknown) {
    const context = this.commands.getContext(); this.closePalette(false);
    const result = await this.commands.execute(id, args, context);
    if (result.status !== 'ok' && result.status !== 'cancelled' && result.message) this.notify(result.message);
    if (result.status === 'ok') {
      try { const recent = JSON.parse(localStorage.getItem('shuding.commands.recent') ?? '[]'); localStorage.setItem('shuding.commands.recent', JSON.stringify([id, ...recent.filter((v: unknown) => typeof v === 'string' && v !== id)].slice(0, 30))); } catch {}
    }
    return result;
  }
  dispose() { clearTimeout(this.noticeTimer); this.finishInput(undefined); this.reader.dispose(); }
}
