import type { OcrPage, OcrPageKey, OcrProgress, ReaderFocusState, RecognizePageInput } from './index';
import type { AppearancePreferences, AppearanceSnapshot } from './appearance';
import type { PluginInfo, CommandInvocation } from '../../packages/plugin-api';
import type { ExtensionEvent, ExtensionMessage } from '../extensions/contracts';
import type { KnowledgeDocument, KnowledgePage, KnowledgeStatus, KnowledgeReadInput, KnowledgeRange, KnowledgeRangeResult } from './knowledge';
import type {
  Anchor,
  AnchorDraft,
  AiSettings,
  ConfirmNoteProposalInput,
  ConversationEvent,
  ConversationSessionSummary,
  ConversationSnapshot,
  FinalizeEphemeralInput,
  FinalizeEphemeralResult,
  OpenConversationInput,
  ListConversationSessionsInput,
  DeleteAnchorInput,
  Note,
  OpenedDocument,
  RecentDocument,
  ReadingState,
  ResumeConversationInput,
  SaveAiSettingsInput,
  SaveConversationNoteInput,
  SaveNoteInput,
  SaveReadingStateInput,
  SendConversationInput,
  ResolveAgentTaskInput,
  BookSearchInput,
  BookSearchResult,
  DocumentChunkInput,
  BookIndexConsentInput,
  BookIndexStatus
} from './index';

export type ShudingApi = {
  version: string;
  listReadingIndexes(bookId: string): Promise<import('./reading-index').ReadingIndex[]>;
  removeReadingIndex(bookId: string, id: string): Promise<void>;
  subscribeReadingIndexes(listener: (bookId: string) => void): () => void;
  getKnowledgeDocument(bookId: string): Promise<KnowledgeDocument>;
  getKnowledgeStatus(bookId: string): Promise<KnowledgeStatus>;
  searchKnowledge(input: BookSearchInput): Promise<import('./knowledge').KnowledgeSearchResult>;
  readKnowledgePage(input: KnowledgeReadInput): Promise<KnowledgePage>;
  readKnowledgeRange(input: KnowledgeRange): Promise<KnowledgeRangeResult>;
  prepareBookKnowledge(bookId: string, semantic?: boolean): Promise<KnowledgeStatus>;
  pauseBookKnowledge(bookId: string): Promise<KnowledgeStatus>;
  cancelKnowledgeRead(requestId: string): Promise<void>;
  subscribeKnowledgeStatus(listener: (status: KnowledgeStatus) => void): () => void;
  listPlugins(): Promise<PluginInfo[]>;
  attachPlugins(): Promise<PluginInfo[]>;
  setPluginEnabled(id: string, enabled: boolean): Promise<PluginInfo[]>;
  installPlugin(): Promise<string | null>;
  removePlugin(id: string): Promise<void>;
  reloadPlugin(id: string): Promise<void>;
  openPluginDirectory(id?: string): Promise<void>;
  subscribeExtensions(listener: (event: ExtensionEvent) => void): () => void;
  sendExtensionMessage(message: ExtensionMessage): void;
  invokeExtensionCommand(runtimeId: string, command: string, args: unknown, context?: CommandInvocation): Promise<unknown>;
  subscribeWorkbenchActions(listener: (action: string) => void): () => void;
  getAppearance(): Promise<AppearanceSnapshot>;
  saveAppearance(input: AppearancePreferences, generation?: number): Promise<AppearanceSnapshot>;
  refreshThemes(): Promise<AppearanceSnapshot>;
  resetAppearance(): Promise<AppearanceSnapshot>;
  importTheme(): Promise<AppearanceSnapshot | null>;
  createTheme(): Promise<AppearanceSnapshot>;
  openThemeDirectory(): Promise<void>;
  subscribeAppearance(listener: (snapshot: AppearanceSnapshot) => void): () => void;
  getReaderFocus(): Promise<ReaderFocusState>;
  setReaderFocus(enabled: boolean): Promise<ReaderFocusState>;
  subscribeReaderFocus(listener: (state: ReaderFocusState) => void): () => void;
  getOcrPage(key: OcrPageKey): Promise<OcrPage | null>;
  recognizePage(input: RecognizePageInput): Promise<OcrPage>;
  cancelOcr(requestId?: string): Promise<void>;
  subscribeOcrProgress(listener: (progress: OcrProgress) => void): () => void;
  openDocument(path?: string): Promise<OpenedDocument | null>;
  listRecentDocuments(): Promise<RecentDocument[]>;
  openRecentDocument(id: string): Promise<OpenedDocument | null>;
  getReadingState(documentFingerprint: string): Promise<ReadingState | null>;
  saveReadingState(input: SaveReadingStateInput): Promise<ReadingState>;
  stageReadingState(input: SaveReadingStateInput): void;
  subscribeReadingErrors(listener: (error: string) => void): () => void;
  indexDocumentChunks(chunks: DocumentChunkInput[]): Promise<void>;
  searchBook(input: BookSearchInput): Promise<BookSearchResult[]>;
  setBookIndexConsent(input: BookIndexConsentInput): Promise<void>;
  getBookIndexStatus(documentFingerprint: string): Promise<BookIndexStatus>;
  resetBookIndexStatus(documentFingerprint: string): Promise<void>;
  saveAnchor(anchor: AnchorDraft): Promise<Anchor>;
  saveNote(input: SaveNoteInput): Promise<Note>;
  deleteAnchor(input: DeleteAnchorInput): Promise<void>;
  deleteAnchorCascade(input: DeleteAnchorInput): Promise<void>;
  deleteNote(noteId: string): Promise<void>;
  loadAnchors(documentId: string): Promise<Anchor[]>;
  loadNotes(anchorIds: string[]): Promise<Note[]>;
  getAiSettings(): Promise<AiSettings>;
  saveAiSettings(input: SaveAiSettingsInput): Promise<AiSettings>;
  openConversation(context: OpenConversationInput): Promise<ConversationSnapshot>;
  resumeConversation(input: ResumeConversationInput): Promise<ConversationSnapshot>;
  listConversationSessions(input: ListConversationSessionsInput): Promise<ConversationSessionSummary[]>;
  sendConversationMessage(input: SendConversationInput): Promise<void>;
  resolveAgentTask(input: ResolveAgentTaskInput): Promise<void>;
  saveConversationNote(input: SaveConversationNoteInput): Promise<FinalizeEphemeralResult>;
  startVoiceStream(): Promise<void>;
  pushVoiceAudio(audio: ArrayBuffer): Promise<void>;
  stopVoiceStream(): Promise<void>;
  subscribeVoiceEvents(listener: (event: { type: 'partial' | 'commit' | 'final'; text: string }) => void): () => void;
  abortConversation(conversationId: string): Promise<void>;
  abandonEphemeralConversation(conversationId: string): Promise<void>;
  confirmNoteProposal(input: ConfirmNoteProposalInput): Promise<Note>;
  discardNoteProposal(proposalId: string): Promise<void>;
  finalizeEphemeral(input: FinalizeEphemeralInput): Promise<FinalizeEphemeralResult>;
  discardConversation(conversationId: string): Promise<void>;
  deleteConversationSession(conversationId: string): Promise<void>;
  subscribeConversationEvents(listener: (event: ConversationEvent) => void): () => void;
};
