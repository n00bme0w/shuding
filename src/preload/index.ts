import { contextBridge, ipcRenderer } from 'electron';
import type { CommandInvocation, PluginInfo } from '../../packages/plugin-api';
import type { ExtensionEvent, ExtensionMessage } from '../extensions/contracts';
import type {
  AiSettings, Anchor,
  AnchorDraft, BookIndexConsentInput,
  BookIndexStatus, BookSearchInput,
  BookSearchResult, ConfirmNoteProposalInput,
  ConversationEvent,
  ConversationSessionSummary,
  ConversationSnapshot, DeleteAnchorInput, DocumentChunkInput, FinalizeEphemeralInput,
  FinalizeEphemeralResult, ListConversationSessionsInput, Note, OcrPage, OcrPageKey, OcrProgress, OpenConversationInput, OpenedDocument, ReaderFocusState, ReadingState, RecentDocument, RecognizePageInput, ResolveAgentTaskInput, ResumeConversationInput,
  SaveAiSettingsInput,
  SaveConversationNoteInput,
  SaveNoteInput,
  SaveReadingStateInput,
  SendConversationInput
} from '../shared';
import type { AppearancePreferences, AppearanceSnapshot } from '../shared/appearance';
import type { ShudingApi } from '../shared/host-api';
import type { KnowledgeDocument, KnowledgePage, KnowledgeStatus, KnowledgeReadInput, KnowledgeRange, KnowledgeRangeResult } from '../shared/knowledge';

const knowledgeListeners = new Set<(status: KnowledgeStatus) => void>();
const readingIndexListeners = new Set<(bookId: string) => void>();
ipcRenderer.on('reader:indexes-changed', (_event, bookId: string) => { for (const listener of readingIndexListeners) listener(bookId); });
ipcRenderer.on('knowledge:status', (_event, status: KnowledgeStatus) => { for (const listener of knowledgeListeners) listener(status); });

const focusListeners = new Set<(state: ReaderFocusState) => void>();
const workbenchListeners = new Set<(action: string) => void>();
const extensionListeners = new Set<(event: ExtensionEvent) => void>();
const extensionAttachment = Date.now().toString(36) + Math.random().toString(36);
ipcRenderer.on('extensions:event', (_event, event: ExtensionEvent) => { for (const listener of extensionListeners) listener(event); });
ipcRenderer.on('workbench:action', (_event, action: string) => { for (const listener of workbenchListeners) listener(action); });
const appearanceListeners = new Set<(snapshot: AppearanceSnapshot) => void>();
ipcRenderer.on('appearance:changed', (_event, snapshot: AppearanceSnapshot) => { for (const listener of appearanceListeners) listener(snapshot); });
const readingErrorListeners = new Set<(error: string) => void>();
ipcRenderer.on('reader:state-error', (_event, error: string) => { for (const listener of readingErrorListeners) listener(error); });
const ocrListeners = new Set<(progress: OcrProgress) => void>();
ipcRenderer.on('reader:focus-changed', (_event, state: ReaderFocusState) => { for (const listener of focusListeners) listener(state); });
ipcRenderer.on('ocr:progress', (_event, progress: OcrProgress) => { for (const listener of ocrListeners) listener(progress); });

const conversationListeners = new Set<(event: ConversationEvent) => void>();
const voiceListeners = new Set<(event: { type: 'partial' | 'commit' | 'final'; text: string }) => void>();

ipcRenderer.on('conversation:event', (_event, payload: unknown) => {
  if (typeof payload !== 'object' || payload === null || !('type' in payload) || !('conversationId' in payload)) {
    return;
  }
  for (const listener of conversationListeners) {
    listener(payload as ConversationEvent);
  }
});

ipcRenderer.on('voice:event', (_event, payload: unknown) => {
  if (typeof payload !== 'object' || payload === null || !('type' in payload) || !('text' in payload)) return;
  for (const listener of voiceListeners) listener(payload as { type: 'partial' | 'commit' | 'final'; text: string });
});

contextBridge.exposeInMainWorld('shuding', {
  version: '0.1.0',
  listReadingIndexes: (bookId: string) => ipcRenderer.invoke('reader:indexes-list', bookId),
  removeReadingIndex: (bookId: string, id: string) => ipcRenderer.invoke('reader:indexes-remove', bookId, id),
  subscribeReadingIndexes: (listener: (bookId: string) => void) => { readingIndexListeners.add(listener); return () => { readingIndexListeners.delete(listener); }; },
  getKnowledgeDocument: (bookId: string) => ipcRenderer.invoke('knowledge:document', bookId) as Promise<KnowledgeDocument>,
  getKnowledgeStatus: (bookId: string) => ipcRenderer.invoke('knowledge:status', bookId) as Promise<KnowledgeStatus>,
  searchKnowledge: (input: BookSearchInput) => ipcRenderer.invoke('knowledge:search', input) as Promise<import('../shared/knowledge').KnowledgeSearchResult>,
  readKnowledgePage: (input: KnowledgeReadInput) => ipcRenderer.invoke('knowledge:read', input) as Promise<KnowledgePage>,
  readKnowledgeRange: (input: KnowledgeRange) => ipcRenderer.invoke('knowledge:range', input) as Promise<KnowledgeRangeResult>,
  prepareBookKnowledge: (bookId: string, semantic = true) => ipcRenderer.invoke('knowledge:prepare', bookId, semantic) as Promise<KnowledgeStatus>,
  pauseBookKnowledge: (bookId: string) => ipcRenderer.invoke('knowledge:pause', bookId) as Promise<KnowledgeStatus>,
  cancelKnowledgeRead: (requestId: string) => ipcRenderer.invoke('knowledge:cancel-read', requestId) as Promise<void>,
  subscribeKnowledgeStatus: (listener: (status: KnowledgeStatus) => void) => { knowledgeListeners.add(listener); return () => { knowledgeListeners.delete(listener); }; },
  listPlugins: () => ipcRenderer.invoke('extensions:list') as Promise<PluginInfo[]>,
  attachPlugins: () => ipcRenderer.invoke('extensions:attach', extensionAttachment) as Promise<PluginInfo[]>,
  setPluginEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke('extensions:enable', id, enabled) as Promise<PluginInfo[]>,
  installPlugin: () => ipcRenderer.invoke('extensions:install') as Promise<string | null>,
  removePlugin: (id: string) => ipcRenderer.invoke('extensions:remove', id) as Promise<void>,
  reloadPlugin: (id: string) => ipcRenderer.invoke('extensions:reload', id) as Promise<void>,
  openPluginDirectory: (id?: string) => ipcRenderer.invoke('extensions:open-directory', id) as Promise<void>,
  subscribeExtensions: (listener: (event: ExtensionEvent) => void) => { extensionListeners.add(listener); return () => { extensionListeners.delete(listener); }; },
  sendExtensionMessage: (message: ExtensionMessage) => ipcRenderer.send('extensions:message', message),
  invokeExtensionCommand: (runtimeId: string, command: string, args: unknown, context?: CommandInvocation) => ipcRenderer.invoke('extensions:invoke', runtimeId, command, args, context) as Promise<unknown>,
  subscribeWorkbenchActions: (listener: (action: string) => void) => { workbenchListeners.add(listener); return () => { workbenchListeners.delete(listener); }; },
  getAppearance: () => ipcRenderer.invoke('appearance:get') as Promise<AppearanceSnapshot>,
  saveAppearance: (input: AppearancePreferences, generation?: number) => ipcRenderer.invoke('appearance:save', input, generation) as Promise<AppearanceSnapshot>,
  refreshThemes: () => ipcRenderer.invoke('appearance:refresh') as Promise<AppearanceSnapshot>,
  resetAppearance: () => ipcRenderer.invoke('appearance:reset') as Promise<AppearanceSnapshot>,
  importTheme: () => ipcRenderer.invoke('appearance:import') as Promise<AppearanceSnapshot | null>,
  createTheme: () => ipcRenderer.invoke('appearance:create') as Promise<AppearanceSnapshot>,
  openThemeDirectory: () => ipcRenderer.invoke('appearance:open-directory') as Promise<void>,
  subscribeAppearance: (listener: (snapshot: AppearanceSnapshot) => void) => { appearanceListeners.add(listener); return () => appearanceListeners.delete(listener); },
  getReaderFocus: () => ipcRenderer.invoke('reader:focus-get') as Promise<ReaderFocusState>,
  setReaderFocus: (enabled: boolean) => ipcRenderer.invoke('reader:focus-set', enabled) as Promise<ReaderFocusState>,
  subscribeReaderFocus: (listener: (state: ReaderFocusState) => void) => { focusListeners.add(listener); return () => focusListeners.delete(listener); },
  getOcrPage: (key: OcrPageKey) => ipcRenderer.invoke('ocr:page-get', key) as Promise<OcrPage | null>,
  recognizePage: (input: RecognizePageInput) => ipcRenderer.invoke('ocr:recognize', input) as Promise<OcrPage>,
  cancelOcr: (requestId?: string) => ipcRenderer.invoke('ocr:cancel', requestId) as Promise<void>,
  subscribeOcrProgress: (listener: (progress: OcrProgress) => void) => { ocrListeners.add(listener); return () => ocrListeners.delete(listener); },
  openDocument: (path?: string) => ipcRenderer.invoke('document:open', path) as Promise<OpenedDocument | null>,
  listRecentDocuments: () => ipcRenderer.invoke('document:recent-list') as Promise<RecentDocument[]>,
  openRecentDocument: (id: string) =>
    ipcRenderer.invoke('document:recent-open', id) as Promise<OpenedDocument | null>,
  getReadingState: (documentFingerprint: string) =>
    ipcRenderer.invoke('reader:state-get', documentFingerprint) as Promise<ReadingState | null>,
  saveReadingState: (input: SaveReadingStateInput) =>
    ipcRenderer.invoke('reader:state-save', input) as Promise<ReadingState>,
  stageReadingState: (input: SaveReadingStateInput) => { ipcRenderer.send('reader:state-stage', input); },
  subscribeReadingErrors: (listener: (error: string) => void) => { readingErrorListeners.add(listener); return () => readingErrorListeners.delete(listener); },
  indexDocumentChunks: (chunks: DocumentChunkInput[]) =>
    ipcRenderer.invoke('book:index-chunks', chunks) as Promise<void>,
  searchBook: (input: BookSearchInput) =>
    ipcRenderer.invoke('book:search', input) as Promise<BookSearchResult[]>,
  setBookIndexConsent: (input: BookIndexConsentInput) =>
    ipcRenderer.invoke('book:index-consent', input) as Promise<void>,
  getBookIndexStatus: (documentFingerprint: string) =>
    ipcRenderer.invoke('book:index-status', documentFingerprint) as Promise<BookIndexStatus>,
  resetBookIndexStatus: (documentFingerprint: string) =>
    ipcRenderer.invoke('book:index-reset', documentFingerprint) as Promise<void>,
  saveAnchor: (anchor: AnchorDraft) => ipcRenderer.invoke('anchor:save', anchor) as Promise<Anchor>,
  saveNote: (input: SaveNoteInput) => ipcRenderer.invoke('note:save', input) as Promise<Note>,
  deleteAnchor: (input: DeleteAnchorInput) => ipcRenderer.invoke('anchor:delete', input) as Promise<void>,
  deleteAnchorCascade: (input: DeleteAnchorInput) => ipcRenderer.invoke('anchor:delete-cascade', input) as Promise<void>,
  deleteNote: (noteId: string) => ipcRenderer.invoke('note:delete', noteId) as Promise<void>,
  loadAnchors: (documentId: string) =>
    ipcRenderer.invoke('anchor:list-by-document', documentId) as Promise<Anchor[]>,
  loadNotes: (anchorIds: string[]) =>
    ipcRenderer.invoke('note:list-by-anchor-ids', anchorIds) as Promise<Note[]>,
  getAiSettings: () => ipcRenderer.invoke('ai:settings-get') as Promise<AiSettings>,
  saveAiSettings: (input: SaveAiSettingsInput) =>
    ipcRenderer.invoke('ai:settings-save', input) as Promise<AiSettings>,
  openConversation: (context: OpenConversationInput) =>
    ipcRenderer.invoke('conversation:open', context) as Promise<ConversationSnapshot>,
  resumeConversation: (input: ResumeConversationInput) =>
    ipcRenderer.invoke('conversation:resume', input) as Promise<ConversationSnapshot>,
  listConversationSessions: (input: ListConversationSessionsInput) =>
    ipcRenderer.invoke('conversation:list-by-document', input) as Promise<ConversationSessionSummary[]>,
  sendConversationMessage: (input: SendConversationInput) =>
    ipcRenderer.invoke('conversation:send', input) as Promise<void>,
  resolveAgentTask: (input: ResolveAgentTaskInput) =>
    ipcRenderer.invoke('conversation:resolve-agent-task', input) as Promise<void>,
  saveConversationNote: (input: SaveConversationNoteInput) =>
    ipcRenderer.invoke('conversation:save-note', input) as Promise<FinalizeEphemeralResult>,
  startVoiceStream: () => ipcRenderer.invoke('voice:start') as Promise<void>,
  pushVoiceAudio: (audio: ArrayBuffer) => ipcRenderer.invoke('voice:chunk', audio) as Promise<void>,
  stopVoiceStream: () => ipcRenderer.invoke('voice:stop') as Promise<void>,
  subscribeVoiceEvents: (listener: (event: { type: 'partial' | 'commit' | 'final'; text: string }) => void) => {
    voiceListeners.add(listener);
    return () => voiceListeners.delete(listener);
  },
  abortConversation: (conversationId: string) =>
    ipcRenderer.invoke('conversation:abort', conversationId) as Promise<void>,
  abandonEphemeralConversation: (conversationId: string) =>
    ipcRenderer.invoke('conversation:abandon-ephemeral', conversationId) as Promise<void>,
  confirmNoteProposal: (input: ConfirmNoteProposalInput) =>
    ipcRenderer.invoke('conversation:confirm-note', input) as Promise<Note>,
  discardNoteProposal: (proposalId: string) =>
    ipcRenderer.invoke('conversation:discard-note', proposalId) as Promise<void>,
  finalizeEphemeral: (input: FinalizeEphemeralInput) =>
    ipcRenderer.invoke('conversation:finalize-ephemeral', input) as Promise<FinalizeEphemeralResult>,
  discardConversation: (conversationId: string) =>
    ipcRenderer.invoke('conversation:discard', conversationId) as Promise<void>,
  deleteConversationSession: (conversationId: string) =>
    ipcRenderer.invoke('conversation:delete-session', conversationId) as Promise<void>,
  subscribeConversationEvents: (listener: (event: ConversationEvent) => void) => {
    conversationListeners.add(listener);
    return () => conversationListeners.delete(listener);
  }
} satisfies ShudingApi);

export type { ShudingApi } from '../shared/host-api';
