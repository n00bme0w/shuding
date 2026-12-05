import type { Capability, PluginManifest, UiContribution, SettingsDefinition, Json, Command } from '../../packages/plugin-api';
const capabilities: Capability[] = ['commands', 'storage', 'reader.observe', 'reader.navigate', 'ui', 'settings'];
export const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9.-]{2,99}$/.test(value);
const settingIdentifier = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]{1,80}$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
export function validateManifest(value: unknown): PluginManifest {
  const m = value as PluginManifest;
  if (!m || m.apiVersion !== 1 || !identifier(m.id) || typeof m.name !== 'string' || !m.name.trim() || m.name.length > 100 || typeof m.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(m.version) || typeof m.main !== 'string' || !/^[\w./-]+\.m?js$/.test(m.main) || m.main.split('/').some(part => part === '..' || !part) || m.main.startsWith('/') || !Array.isArray(m.capabilities) || m.capabilities.some(c => !capabilities.includes(c)) || new Set(m.capabilities).size !== m.capabilities.length) throw new Error('插件清单无效或使用了不支持的 API / 权限');
  return { apiVersion: 1, id: m.id, name: m.name.trim(), version: m.version, main: m.main, capabilities: [...m.capabilities], description: typeof m.description === 'string' ? m.description.slice(0, 400) : undefined };
}
export function assertPayload(value: unknown) {
  const serialized = JSON.stringify(value);
  if (serialized === undefined || serialized.length > 2_000_000) throw new Error('插件消息过大或无效');
}
export function requiredCapability(method: string): Capability | undefined {
  if (method.startsWith('commands.')) return 'commands';
  if (method.startsWith('storage.')) return 'storage';
  if (['reader.getSession', 'reader.getStructure', 'reader.observe', 'reader.unobserve'].includes(method)) return 'reader.observe';
  if (method === 'reader.navigate') return 'reader.navigate';
  if (method.startsWith('ui.')) return 'ui';
  if (method.startsWith('settings.')) return 'settings';
  return undefined;
}
export function validateCommand(value: unknown, pluginId: string): Command {
  assertPayload(value); const command = value as Command;
  if (!command || typeof command.id !== 'string' || !command.id.startsWith(pluginId + '.') || !/^[a-zA-Z0-9._-]{1,200}$/.test(command.id) || !command.titles || ['zh-CN', 'en'].some(locale => typeof command.titles[locale as 'zh-CN' | 'en'] !== 'string' || !command.titles[locale as 'zh-CN' | 'en'].trim() || command.titles[locale as 'zh-CN' | 'en'].length > 140) || (command.aliases !== undefined && (!Array.isArray(command.aliases) || command.aliases.length > 40 || command.aliases.some(alias => typeof alias !== 'string' || alias.length > 100))) || (command.enablement !== undefined && !['document', 'pdf'].includes(command.enablement))) throw new Error('无效插件命令');
  return { id: command.id, titles: { 'zh-CN': command.titles['zh-CN'], en: command.titles.en }, aliases: command.aliases, enablement: command.enablement };
}
export function validateSettings(value: unknown): { definition: SettingsDefinition; values: Record<string, Json> } {
  assertPayload(value);
  const input = value as { definition: SettingsDefinition; values: Record<string, Json> }, definition = input?.definition;
  if (!definition || !settingIdentifier(definition.id) || typeof definition.title !== 'string' || definition.title.length > 100 || !Array.isArray(definition.fields) || definition.fields.length > 40 || new Set(definition.fields.map(field => field?.id)).size !== definition.fields.length) throw new Error('无效插件设置');
  const values: Record<string, Json> = {};
  for (const field of definition.fields) {
    if (field?.description !== undefined && (typeof field.description !== 'string' || field.description.length > 500)) throw new Error('无效设置说明');
    if (!field || !settingIdentifier(field.id) || typeof field.title !== 'string' || field.title.length > 100 || !['boolean', 'number', 'string', 'select'].includes(field.type)) throw new Error('无效设置字段');
    if (field.type === 'number' && (!Number.isFinite(field.min) || !Number.isFinite(field.max) || field.max < field.min || !Number.isFinite(field.default) || field.default < field.min || field.default > field.max || (field.step !== undefined && (!Number.isFinite(field.step) || field.step <= 0)))) throw new Error('无效设置数值范围');
    if (field.type === 'select' && (!Array.isArray(field.options) || field.options.length > 50 || field.options.some(option => typeof option.label !== 'string' || typeof option.value !== 'string') || !field.options.some(option => option.value === field.default))) throw new Error('无效设置选项');
    if ((field.type === 'boolean' && typeof field.default !== 'boolean') || (field.type === 'string' && typeof field.default !== 'string')) throw new Error('无效设置默认值');
    const current = input.values?.[field.id] ?? field.default;
    values[field.id] = field.type === 'boolean' ? typeof current === 'boolean' ? current : field.default : field.type === 'number' ? typeof current === 'number' && Number.isFinite(current) && current >= field.min && current <= field.max ? current : field.default : field.type === 'select' ? field.options.some(option => option.value === current) ? current : field.default : typeof current === 'string' && current.length <= 4000 ? current : field.default;
  }
  return { definition, values };
}
export function validateContribution(value: unknown, pluginId: string): UiContribution {
  assertPayload(value); const item = value as UiContribution;
  const ownCommand = (command: unknown) => typeof command === 'string' && command.startsWith(pluginId + '.') && command.length <= 200;
  if (item?.label !== undefined && (typeof item.label !== 'string' || item.label.length > 500)) throw new Error('无效贡献标签');
  if (['library.book.meta', 'reader.page.corner'].includes(item?.slot) && (item.command !== undefined || item.nodes?.some(node => !['text', 'progress'].includes(node.type)))) throw new Error('该装饰位置只支持文字和进度');
  if (!item || typeof item.id !== 'string' || !/^[\w.-]{1,100}$/.test(item.id) || !['panel', 'reader.footer', 'reader.page.corner', 'library.book.meta', 'modal'].includes(item.slot) || typeof item.title !== 'string' || item.title.length > 150 || (item.command !== undefined && !ownCommand(item.command)) || (item.value !== undefined && (!Number.isFinite(item.value) || item.value < 0 || item.value > 1)) || (item.bookId !== undefined && (typeof item.bookId !== 'string' || item.bookId.length > 256)) || (item.unit !== undefined && (!Number.isInteger(item.unit) || item.unit < 0))) throw new Error('无效的界面贡献');
  if (item.nodes !== undefined && (!Array.isArray(item.nodes) || item.nodes.length > 100)) throw new Error('界面贡献过大');
  for (const node of item.nodes ?? []) {
    if (!node || !['text', 'progress', 'actions', 'grid'].includes(node.type)) throw new Error('不支持的 UI 节点');
    if (node.type === 'text' && (typeof node.text !== 'string' || node.text.length > 10000)) throw new Error('无效文字');
    if (node.type === 'progress' && (typeof node.label !== 'string' || !Number.isFinite(node.value) || node.value < 0 || node.value > 1)) throw new Error('无效进度值');
    if (node.type === 'actions' && (!Array.isArray(node.actions) || node.actions.length > 20 || node.actions.some(action => typeof action.label !== 'string' || !ownCommand(action.command)))) throw new Error('无效动作');
    if (node.type === 'grid' && (!Array.isArray(node.items) || node.items.length > 50000 || node.items.some(cell => typeof cell.label !== 'string' || !['read', 'partial', 'unread'].includes(cell.state) || (cell.command !== undefined && !ownCommand(cell.command))))) throw new Error('无效网格');
  }
  return item;
}
