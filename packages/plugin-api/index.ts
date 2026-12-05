/** Public API v1. No Electron, Node, React, DOM or application implementation imports. */
export type Disposable = { dispose(): void };
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Capability = 'commands' | 'storage' | 'reader.observe' | 'reader.navigate' | 'ui' | 'settings';
export type PluginManifest = {
  apiVersion: 1; id: string; name: string; version: string; description?: string;
  main: string; capabilities: Capability[];
};
export type PluginInfo = PluginManifest & { enabled: boolean; bundled: boolean; status: 'disabled' | 'starting' | 'running' | 'error'; error?: string };
export type Command = { id: string; titles: { 'zh-CN': string; en: string }; aliases?: string[]; enablement?: 'document' | 'pdf' };
export type ReaderSession = {
  bookId: string; sessionId: string; title: string; kind: 'pdf' | 'epub';
  unitCount: number; currentUnit: number; strategy: string;
};
export type ReaderUnit = { index: number; label: string; target: string; characters?: number };
export type ReaderStructure = { session: ReaderSession; units: ReaderUnit[] };
export type VisibleRegion = { unit: number; viewId: string; x: number; y: number; width: number; height: number; characters?: number; basis: string };
export type ReaderObservation = { session: ReaderSession | null; timestamp: number; idleMs?: number; active: boolean; regions: VisibleRegion[] };
export type ReaderTarget = { sessionId: string; unit: number };
export type UiAction = { label: string; command: string; args?: Json; primary?: boolean };
export type UiNode =
  | { type: 'text'; text: string; tone?: 'muted' | 'accent'; size?: 'title' | 'body' }
  | { type: 'progress'; value: number; label: string }
  | { type: 'actions'; actions: UiAction[] }
  | { type: 'grid'; items: { label: string; state: 'read' | 'partial' | 'unread'; command?: string; args?: Json }[] };
export type UiContribution = {
  id: string; slot: 'panel' | 'reader.footer' | 'reader.page.corner' | 'library.book.meta' | 'modal';
  title: string; bookId?: string; unit?: number; command?: string; nodes?: UiNode[];
  value?: number; label?: string; achievement?: boolean;
};
export type StorageRecord<T extends Json = Json> = { revision: number; value: T | null };
export type SettingField = { id: string; title: string; description?: string } & (
  | { type: 'boolean'; default: boolean }
  | { type: 'number'; default: number; min: number; max: number; step?: number }
  | { type: 'string'; default: string }
  | { type: 'select'; default: string; options: { value: string; label: string }[] }
);
export type SettingsDefinition = { id: string; title: string; fields: SettingField[] };
export type CommandInvocation = { bookId?: string; sessionId?: string; kind?: 'pdf' | 'epub' };
export interface PluginContext {
  readonly manifest: PluginManifest;
  commands: { register(command: Command, handler: (args: Json | undefined, invocation: CommandInvocation) => unknown | Promise<unknown>): Disposable };
  reader: {
    getSession(): Promise<ReaderSession | null>;
    getStructure(): Promise<ReaderStructure | null>;
    observe(listener: (observation: ReaderObservation) => void): Disposable;
    navigate(target: ReaderTarget): Promise<void>;
  };
  storage: {
    get<T extends Json>(key: string): Promise<T | null>;
    set(key: string, value: Json): Promise<void>;
    update<T extends Json>(key: string, reducer: (value: T | null) => T): Promise<T>;
  };
  settings: {
    register(definition: SettingsDefinition, onChange?: (values: Record<string, Json>) => void): Promise<Disposable>;
    get(id: string): Promise<Record<string, Json>>;
  };
  ui: { set(contribution: UiContribution): Disposable; remove(id: string): void; openPanel(id: string): Promise<void>; openSettings(id: string): Promise<void>; notify(message: string): void };
  onDispose(cleanup: () => void): void;
}
