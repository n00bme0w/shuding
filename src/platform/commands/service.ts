import { ObservableState } from '../lifecycle/scope';
import { commandUnavailable, type CommandContext, type CommandDefinition, type CommandHandler, type CommandResult } from './contracts';

export class CommandService {
  private entries = new Map<string, { definition: CommandDefinition; handler: CommandHandler }>();
  readonly catalog = new ObservableState<CommandDefinition[]>([]);
  private context: () => CommandContext = () => ({});
  bindContext(provider: () => CommandContext) { this.context = provider; return () => { if (this.context === provider) this.context = () => ({}); }; }
  getContext = () => ({ ...this.context() });
  register(definition: CommandDefinition, handler: CommandHandler) {
    if (this.entries.has(definition.id)) throw new Error('Duplicate command: ' + definition.id);
    const entry = { definition, handler };
    this.entries.set(definition.id, entry); this.publish();
    return { dispose: () => { if (this.entries.get(definition.id) === entry) { this.entries.delete(definition.id); this.publish(); } } };
  }
  private publish() { this.catalog.set([...this.entries.values()].map(entry => entry.definition)); }
  async execute(id: string, args?: unknown, captured = this.getContext(), signal = new AbortController().signal): Promise<CommandResult> {
    const entry = this.entries.get(id);
    if (!entry) return { status: 'unavailable', message: '命令暂不可用' };
    if (signal.aborted) return { status: 'cancelled' };
    const current = this.getContext();
    if (entry.definition.enablement && captured.sessionId && current.sessionId !== captured.sessionId) return { status: 'stale', message: '书籍已切换，请重新选择命令' };
    const reason = commandUnavailable(entry.definition, current);
    if (reason) return { status: 'unavailable', message: reason };
    try { const value = await entry.handler(args, captured, signal); return signal.aborted ? { status: 'cancelled' } : { status: 'ok', value }; }
    catch (error) { return error instanceof Error && error.name === 'AbortError' ? { status: 'cancelled' } : { status: 'failed', message: error instanceof Error ? error.message : String(error) }; }
  }
}
