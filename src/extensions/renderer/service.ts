import type { PluginInfo, Command, UiContribution, SettingsDefinition, Json } from '../../../packages/plugin-api';
import type { ExtensionEvent, ExtensionRequest } from '../contracts';
import type { WorkbenchService } from '../../workbench/service';
import { ObservableState, DisposableScope } from '../../platform/lifecycle/scope';
import { validateCommand, validateContribution, validateSettings } from '../validation';

export type OwnedContribution = { runtimeId: string; pluginId: string; value: UiContribution };
export type OwnedSettings = { runtimeId: string; pluginId: string; definition: SettingsDefinition; values: Record<string, Json> };
export class ExtensionService {
  readonly state = new ObservableState<{ plugins: PluginInfo[]; contributions: OwnedContribution[]; settings: OwnedSettings[] }>({ plugins: [], contributions: [], settings: [] });
  private runtimes = new Map<string, { pluginId: string; scope: DisposableScope; commands: Map<string, { dispose(): void }>; panels: Map<string, { dispose(): void }>; settings: Map<string, { dispose(): void }>; unobserve?: () => void }>();
  constructor(private workbench: WorkbenchService) {}
  connect() {
    if (!window.shuding?.subscribeExtensions) return () => {};
    let disposed = false;
    const off = window.shuding.subscribeExtensions(event => { if (!disposed) this.event(event); });
    void window.shuding.attachPlugins().then(plugins => { if (!disposed) this.state.update({ plugins }); }).catch(error => { if (!disposed) this.workbench.notify(String(error)); });
    return () => { disposed = true; off(); for (const id of [...this.runtimes.keys()]) this.remove(id); };
  }
  private event(event: ExtensionEvent) {
    if (event.type === 'plugins') this.state.update({ plugins: event.plugins });
    else if (event.type === 'remove') this.remove(event.runtimeId);
    else void this.request(event.request);
  }
  private remove(runtimeId: string) {
    const runtime = this.runtimes.get(runtimeId);
    if (runtime) { runtime.scope.dispose(); runtime.unobserve?.(); for (const entries of [runtime.commands, runtime.panels, runtime.settings]) for (const entry of entries.values()) entry.dispose(); }
    this.runtimes.delete(runtimeId);
    this.state.update({ contributions: this.state.getSnapshot().contributions.filter(item => item.runtimeId !== runtimeId), settings: this.state.getSnapshot().settings.filter(item => item.runtimeId !== runtimeId) });
  }
  private async request(request: ExtensionRequest) {
    let runtime = this.runtimes.get(request.runtimeId);
    if (!runtime) { runtime = { pluginId: request.pluginId, scope: new DisposableScope(), commands: new Map(), panels: new Map(), settings: new Map() }; this.runtimes.set(request.runtimeId, runtime); }
    const { scope } = runtime;
    const ownId = (id: string) => request.pluginId + '.' + id;
    const send = (value?: unknown, error?: string) => { if (!scope.signal.aborted) window.shuding.sendExtensionMessage({ type: 'response', response: { runtimeId: request.runtimeId, requestId: request.requestId, value: value ?? null, error } }); };
    try {
      let value: unknown = null;
      switch (request.method) {
        case 'commands.register': {
          const command = validateCommand(request.args, request.pluginId);
          if (runtime.commands.size >= 100) throw new Error('插件命令过多');
          const registration = this.workbench.commands.register({ ...command, owner: this.state.getSnapshot().plugins.find(plugin => plugin.id === request.pluginId)?.name ?? request.pluginId }, (args, context) => window.shuding.invokeExtensionCommand(request.runtimeId, command.id, args, context));
          runtime.commands.set(command.id, registration); break;
        }
        case 'commands.remove': runtime.commands.get(String(request.args))?.dispose(); runtime.commands.delete(String(request.args)); break;
        case 'reader.getSession': value = this.workbench.reader.state.getSnapshot(); break;
        case 'reader.getStructure': value = await this.workbench.reader.getStructure(); break;
        case 'reader.navigate': await this.workbench.reader.navigate(request.args as { sessionId: string; unit: number }); break;
        case 'reader.observe': {
          runtime.unobserve?.();
          const unsubscribe = this.workbench.reader.subscribe(observation => window.shuding.sendExtensionMessage({ type: 'event', runtimeId: request.runtimeId, name: 'reader.observation', value: observation }));
          runtime.unobserve = unsubscribe; break;
        }
        case 'reader.unobserve': runtime.unobserve?.(); runtime.unobserve = undefined; break;
        case 'ui.set': {
          const item = validateContribution(request.args, request.pluginId);
          const all = this.state.getSnapshot().contributions;
          const other = all.filter(value => value.runtimeId === request.runtimeId && value.value.id !== item.id);
          if (JSON.stringify(other.map(value => value.value)).length + JSON.stringify(item).length > 4_000_000) throw new Error('插件界面超出 4 MB 限额');
          if (all.filter(value => value.runtimeId === request.runtimeId).length >= 200 && !all.some(value => value.runtimeId === request.runtimeId && value.value.id === item.id)) throw new Error('插件界面贡献过多');
          if (item.slot === 'panel' && !runtime.panels.has(item.id)) { const panel = this.workbench.registerPanel({ id: ownId(item.id), title: item.title, owner: request.pluginId }); runtime.panels.set(item.id, panel); }
          this.state.update({ contributions: [...all.filter(value => !(value.runtimeId === request.runtimeId && value.value.id === item.id)), { runtimeId: request.runtimeId, pluginId: request.pluginId, value: item }] }); break;
        }
        case 'ui.remove': {
          const id = String(request.args); runtime.panels.get(id)?.dispose(); runtime.panels.delete(id);
          this.state.update({ contributions: this.state.getSnapshot().contributions.filter(item => !(item.runtimeId === request.runtimeId && item.value.id === id)) }); break;
        }
        case 'ui.openPanel': if (!runtime.panels.has(String(request.args))) throw new Error('插件面板尚未注册'); this.workbench.openPanel(ownId(String(request.args))); break;
        case 'ui.openSettings': if (!runtime.settings.has(String(request.args))) throw new Error('插件设置尚未注册'); this.workbench.openSettings(ownId(String(request.args))); break;
        case 'settings.validate': value = validateSettings(request.args); break;
        case 'settings.register': {
          const settings = validateSettings(request.args), id = settings.definition.id;
          if (runtime.settings.size >= 10 && !runtime.settings.has(id)) throw new Error('插件设置页面过多');
          if (!runtime.settings.has(id)) runtime.settings.set(id, this.workbench.registerSettings({ id: ownId(id), title: settings.definition.title, owner: request.pluginId }));
          this.state.update({ settings: [...this.state.getSnapshot().settings.filter(item => !(item.runtimeId === request.runtimeId && item.definition.id === id)), { ...settings, runtimeId: request.runtimeId, pluginId: request.pluginId }] });
          value = settings; break;
        }
        case 'settings.remove': { const id = String(request.args); runtime.settings.get(id)?.dispose(); runtime.settings.delete(id); this.state.update({ settings: this.state.getSnapshot().settings.filter(item => !(item.runtimeId === request.runtimeId && item.definition.id === id)) }); break; }
        case 'ui.notify': if (typeof request.args !== 'string' || request.args.length > 500) throw new Error('无效通知'); this.workbench.notify(request.args); break;
        default: throw new Error('不支持的插件 API');
      }
      send(value);
    } catch (error) { send(undefined, error instanceof Error ? error.message : String(error)); }
  }
  dismiss(runtimeId: string, id: string) {
    this.state.update({ contributions: this.state.getSnapshot().contributions.filter(item => !(item.runtimeId === runtimeId && item.value.id === id)) });
    window.shuding.sendExtensionMessage({ type: 'event', runtimeId, name: 'ui.dismiss', value: id });
  }
  updateSetting(item: OwnedSettings, field: string, value: Json) { window.shuding.sendExtensionMessage({ type: 'event', runtimeId: item.runtimeId, name: 'settings.change', value: { id: item.definition.id, field, value } }); }
}
