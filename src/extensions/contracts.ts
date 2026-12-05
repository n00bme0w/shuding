import type { PluginInfo } from '../../packages/plugin-api';
export type ExtensionRequest = { runtimeId: string; requestId: number; pluginId: string; method: string; args: unknown };
export type ExtensionResponse = { runtimeId: string; requestId: number; value?: unknown; error?: string };
export type ExtensionEvent =
  | { type: 'request'; request: ExtensionRequest }
  | { type: 'remove'; runtimeId: string }
  | { type: 'plugins'; plugins: PluginInfo[] };
export type ExtensionMessage = { type: 'response'; response: ExtensionResponse } | { type: 'event'; runtimeId: string; name: string; value: unknown };
