import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { UiContribution, UiNode } from '../../../packages/plugin-api';
import { ExtensionService, type OwnedContribution, type OwnedSettings } from './service';
import { useWorkbench } from '../../workbench/react';
import { Icon } from '../../renderer/ui/Icon';
import { useReadingMotion } from '../../renderer/ui/motion';
import './extensions.css';

const Context = createContext<ExtensionService | null>(null);
function useExtensions() { const value = useContext(Context); if (!value) throw new Error('ExtensionProvider missing'); return value; }
function useExtensionState() { const service = useExtensions(); return useSyncExternalStore(service.state.subscribe, service.state.getSnapshot); }
export function ExtensionProvider({ children }: { children: ReactNode }) {
  const workbench = useWorkbench(), [service] = useState(() => new ExtensionService(workbench));
  useEffect(() => service.connect(), [service]);
  return <Context.Provider value={service}>{children}<ExtensionModals /></Context.Provider>;
}
export function ExtensionSlot({ slot, bookId, unit }: { slot: UiContribution['slot']; bookId?: string; unit?: number }) {
  const state = useExtensionState(), workbench = useWorkbench();
  const session = useSyncExternalStore(workbench.reader.state.subscribe, workbench.reader.state.getSnapshot);
  const id = bookId ?? session?.bookId;
  const values = state.contributions.filter(item => item.value.slot === slot && (!item.value.bookId || item.value.bookId === id) && (item.value.unit === undefined || item.value.unit === unit));
  if (!values.length) return null;
  return <div className={'extension-slot extension-slot-' + slot.replaceAll('.', '-')} data-extension-slot={slot}>{values.map(item => <div key={item.runtimeId + ':' + item.value.id} className="extension-item">
    {item.value.label ? item.value.command ? <button type="button" onClick={() => void workbench.run(item.value.command!)} title={item.value.title}>{item.value.label}</button> : <span title={item.value.title}>{item.value.label}</span> : null}
    {item.value.value !== undefined ? <progress max={1} value={item.value.value} aria-label={item.value.title} /> : null}
    <Nodes nodes={item.value.nodes} />
  </div>)}</div>;
}
function Nodes({ nodes }: { nodes?: UiNode[] }) {
  const workbench = useWorkbench();
  return <>{nodes?.map((node, index) => node.type === 'text' ? <p key={index} className={'extension-text ' + (node.tone ?? '') + ' ' + (node.size ?? '')}>{node.text}</p> : node.type === 'progress' ? <div className="extension-progress" key={index}><span>{node.label}</span><progress max={1} value={node.value} aria-label={node.label} /></div> : node.type === 'actions' ? <div key={index} className="extension-actions">{node.actions.map((action, at) => <button key={at} className={action.primary ? 'primary' : ''} type="button" onClick={() => void workbench.run(action.command, action.args)}>{action.label}</button>)}</div> : <VirtualGrid key={index} items={node.items} />)}</>;
}
/** Bounded DOM even for very long PDFs and EPUBs. */
function VirtualGrid({ items }: { items: Extract<UiNode, { type: 'grid' }>['items'] }) {
  const workbench = useWorkbench(), ref = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState({ columns: 8, scroll: 0, height: 340 });
  useLayoutEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(() => setGeometry(value => ({ ...value, columns: Math.max(1, Math.floor(element.clientWidth / 40)), height: element.clientHeight })));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  const rows = Math.ceil(items.length / geometry.columns), first = Math.max(0, Math.floor(geometry.scroll / 40) - 2), last = Math.min(rows, first + Math.ceil(geometry.height / 40) + 5);
  return <div ref={ref} className="extension-grid-scroll" tabIndex={0} aria-label="阅读单元地图" onScroll={event => { const scroll = event.currentTarget.scrollTop; setGeometry(value => ({ ...value, scroll })); }}><div className="extension-grid" style={{ height: rows * 40 }}><div className="extension-grid-window" style={{ top: first * 40, gridTemplateColumns: `repeat(${geometry.columns}, minmax(0, 1fr))` }}>{items.slice(first * geometry.columns, last * geometry.columns).map((item, at) => <button key={first * geometry.columns + at} type="button" className={'extension-grid-cell ' + item.state} title={item.label + (item.state === 'read' ? ' · 已读' : item.state === 'partial' ? ' · 阅读中' : ' · 未读')} aria-label={item.label + (item.state === 'read' ? ' 已读' : item.state === 'partial' ? ' 阅读中' : ' 未读')} onClick={() => { if (item.command) void workbench.run(item.command, item.args); }}>{item.label}</button>)}</div></div></div>;
}
export function ExtensionPanel({ id }: { id: string }) {
  const state = useExtensionState();
  const item = state.contributions.find(item => item.value.slot === 'panel' && item.pluginId + '.' + item.value.id === id);
  return item ? <section className="extension-panel"><Nodes nodes={item.value.nodes} /></section> : null;
}
const capabilityLabels: Record<string, string> = { commands: '注册命令', storage: '插件私有存储', 'reader.observe': '阅读位置与可见范围', 'reader.navigate': '书内跳转', ui: '工作台界面', settings: '插件设置' };
export function ExtensionSettings({ id }: { id: string }) {
  const state = useExtensionState(), workbench = useWorkbench(), [pending, setPending] = useState('');
  if (id !== 'extensions') { const item = state.settings.find(item => item.pluginId + '.' + item.definition.id === id); return item ? <PluginSettings key={item.runtimeId + ':' + item.definition.id} item={item} /> : null; }
  async function action(key: string, task: () => Promise<unknown>) {
    setPending(key); try { await task(); } catch (error) { workbench.notify(error instanceof Error ? error.message : String(error)); } finally { setPending(''); }
  }
  return <div className="extension-settings" role="tabpanel" id="settings-extensions" aria-labelledby="settings-tab-extensions"><div className="extension-settings-header"><h3>插件</h3><button type="button" disabled={!!pending || !window.shuding?.installPlugin} onClick={() => void action('install', () => window.shuding.installPlugin())}><Icon name="plus" size={14} />安装本地插件</button></div>
    {state.plugins.map(plugin => <article className="extension-card" key={plugin.id} data-plugin-id={plugin.id}><div className="extension-card-header"><div><strong>{plugin.name}</strong><small>{plugin.version}{plugin.bundled ? ' · 内置' : ''}</small></div><button type="button" className="extension-switch" role="switch" aria-checked={plugin.enabled} aria-label={'启用' + plugin.name} disabled={!!pending} onClick={() => void action(plugin.id, () => window.shuding.setPluginEnabled(plugin.id, !plugin.enabled))}><span /></button></div>
      {plugin.description ? <p>{plugin.description}</p> : null}<div className="extension-capabilities">{plugin.capabilities.map(capability => <span key={capability}>{capabilityLabels[capability]}</span>)}</div>
      <div className="extension-card-footer"><span role="status">{plugin.error ? plugin.error : plugin.status === 'running' ? '运行中' : plugin.status === 'starting' ? '启动中…' : plugin.enabled ? '等待启动' : '已停用'}</span><button type="button" disabled={!!pending} onClick={() => void action(plugin.id, () => window.shuding.openPluginDirectory(plugin.id))}>打开目录</button><button type="button" disabled={!!pending} onClick={() => void action(plugin.id, () => window.shuding.reloadPlugin(plugin.id))}>重新加载</button>{!plugin.bundled ? <button type="button" disabled={!!pending} onClick={() => void action(plugin.id, () => window.shuding.removePlugin(plugin.id))}>移除</button> : null}</div>
    </article>)}
    {!state.plugins.length ? <p className="extension-empty">暂无可用插件</p> : null}
  </div>;
}
function PluginSettings({ item }: { item: OwnedSettings }) {
  const service = useExtensions();
  return <div className="extension-settings" role="tabpanel" id={'settings-' + item.pluginId + '.' + item.definition.id} aria-labelledby={'settings-tab-' + item.pluginId + '.' + item.definition.id}><h3>{item.definition.title}</h3>{item.definition.fields.map(field => <label className="extension-setting-field" key={field.id}>
    <span><strong>{field.title}</strong>{field.description ? <small>{field.description}</small> : null}</span>
    {field.type === 'boolean' ? <input type="checkbox" aria-label={field.title} checked={item.values[field.id] === true} onChange={event => service.updateSetting(item, field.id, event.target.checked)} /> : field.type === 'select' ? <select aria-label={field.title} value={String(item.values[field.id])} onChange={event => service.updateSetting(item, field.id, event.target.value)}>{field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : <input key={String(item.values[field.id])} aria-label={field.title} type={field.type === 'number' ? 'number' : 'text'} min={field.type === 'number' ? field.min : undefined} max={field.type === 'number' ? field.max : undefined} step={field.type === 'number' ? field.step ?? 1 : undefined} defaultValue={String(item.values[field.id])} onBlur={event => service.updateSetting(item, field.id, field.type === 'number' ? Number(event.target.value) : event.target.value)} />}
  </label>)}</div>;
}
function ExtensionModals() {
  const state = useExtensionState(), workbench = useWorkbench();
  const session = useSyncExternalStore(workbench.reader.state.subscribe, workbench.reader.state.getSnapshot);
  const item = state.contributions.find(item => item.value.slot === 'modal' && (!item.value.bookId || item.value.bookId === session?.bookId));
  return <AnimatePresence>{item ? <ExtensionModal key={item.runtimeId + item.value.id} item={item} /> : null}</AnimatePresence>;
}
function ExtensionModal({ item }: { item: OwnedContribution }) {
  const service = useExtensions(), dialog = useRef<HTMLElement>(null), motionStyle = useReadingMotion();
  const close = () => service.dismiss(item.runtimeId, item.value.id);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; dialog.current?.querySelector<HTMLButtonElement>('button')?.focus(); return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); }; }, []);
  return <motion.div className="extension-modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={motionStyle.transition} onMouseDown={event => { if (event.target === event.currentTarget) close(); }}><motion.section ref={dialog} className={'extension-modal' + (item.value.achievement ? ' extension-achievement' : '')} role="dialog" aria-modal="true" aria-label={item.value.title} initial={motionStyle.reducedMotion ? {} : { opacity: 0, y: 12, scale: .98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }} transition={motionStyle.drawerTransition} onKeyDown={event => {
    event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Tab') { const buttons = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]') ?? []); const first = buttons[0], last = buttons.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
  }}><button className="extension-modal-close" type="button" aria-label="关闭" onClick={close}><Icon name="close" size={18} /></button>{item.value.achievement ? <div className="extension-achievement-mark"><Icon name="award" size={44} /></div> : null}<h2>{item.value.title}</h2><Nodes nodes={item.value.nodes} /></motion.section></motion.div>;
}
