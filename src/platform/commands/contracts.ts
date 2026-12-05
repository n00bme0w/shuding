export type LocalizedTitle = { 'zh-CN': string; en: string };
export type CommandContext = {
  bookId?: string;
  sessionId?: string;
  kind?: 'pdf' | 'epub';
  pageIndex?: number;
  pageCount?: number;
  hasSelection?: boolean;
  focusMode?: boolean;
};
export type CommandDefinition = {
  id: string;
  titles: LocalizedTitle;
  aliases?: string[];
  keywords?: string[];
  category?: string;
  shortcut?: string;
  owner?: string;
  enablement?: 'document' | 'pdf' | 'selection';
};
export type CommandHandler = (args: unknown, context: CommandContext, signal: AbortSignal) => unknown | Promise<unknown>;
export type CommandResult = { status: 'ok'; value?: unknown } | { status: 'cancelled' | 'unavailable' | 'stale' | 'failed'; message?: string };
export type CommandMatch = { command: CommandDefinition; score: number; matchedText: string; indices: number[] };

export function commandUnavailable(command: CommandDefinition, context: CommandContext) {
  if (command.enablement && !context.bookId) return '先打开一本书';
  if (command.enablement === 'pdf' && context.kind !== 'pdf') return '仅适用于 PDF';
  if (command.enablement === 'selection' && !context.hasSelection) return '先选择原文';
  return '';
}
