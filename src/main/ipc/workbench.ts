import { BrowserWindow, dialog, ipcMain, shell, type WebContents } from 'electron';
import {
  createAnchor,
  deleteAnchor, getAnchorsByDocumentId, getBookIndexStatus, getNotesByAnchorIds, getOcrPage, getReadingState,
  getRecentDocumentById,
  listRecentDocuments, replaceDocumentChunks, resetBookIndexStatus, saveAnchor,
  saveBookIndexStatus, saveNote
} from '../../db/store';
import type {
  AnchorDraft, BookIndexConsentInput, BookSearchInput, ConfirmNoteProposalInput,
  ConversationContext,
  ConversationEvent,
  DeleteAnchorInput, DocumentChunkInput, FinalizeEphemeralInput,
  ListConversationSessionsInput, OcrPageKey, RecognizePageInput, ResumeConversationInput,
  SaveAiSettingsInput,
  SaveConversationNoteInput,
  SaveNoteInput,
  SaveReadingStateInput,
  SendConversationInput
} from '../../shared';
import { type AppearancePreferences } from '../../shared/appearance';
import {
  abandonEphemeralConversation,
  abortConversation,
  confirmNoteProposal,
  deleteAnchorCascade,
  deleteConversationSession,
  deleteNoteEntry,
  discardConversation,
  discardNoteProposal,
  finalizeEphemeral,
  getSettings,
  listConversationSessions,
  openConversation,
  resolveAgentTask,
  resumeConversation,
  saveConversationNote,
  saveSettings,
  sendConversationMessage
} from '../ai/service';
import { createAppearanceService } from '../appearance/service';
import { voiceSessions } from '../asr/session';
import { registerKnowledgeIpc } from '../knowledge/ipc';
import { getDocumentKnowledge } from '../knowledge/service';
import { listReadingIndexes, removeReadingIndex } from '../reader/indexes';
import { cancelOcr, recognizePage, validateOcrPageKey } from '../ocr/service';
import { createReaderFocusController } from '../reader/focus';
import { createReadingStateWriter } from '../reader/position';

import type { CommandInvocation } from '../../../packages/plugin-api';
import type { ExtensionMessage } from '../../extensions/contracts';
import type { ExtensionManager } from '../../extensions/main/manager';
import { assertIdentity } from '../../infrastructure/electron/identities';
import { readDocument } from '../documents/service';

export function registerWorkbenchIpc(dependencies: {
  readerFocus: Map<number, ReturnType<typeof createReaderFocusController>>;
  readingWriter: ReturnType<typeof createReadingStateWriter>;
  appearance: ReturnType<typeof createAppearanceService>;
  extensions: ExtensionManager;
}) {
const { readerFocus, readingWriter, appearance, extensions } = dependencies;
registerKnowledgeIpc();
const assertTrustedSender = (event: Parameters<typeof assertIdentity>[0]) => assertIdentity(event, 'workbench');
const trustedIpc = {
  handle(channel: string, listener: Parameters<typeof ipcMain.handle>[1]) {
    ipcMain.handle(channel, (event, ...args) => { assertTrustedSender(event); return listener(event, ...args); });
  },
  on(channel: string, listener: (event: import('electron').IpcMainEvent, ...args: any[]) => void) {
    ipcMain.on(channel, (event, ...args) => { try { assertTrustedSender(event); listener(event, ...args); } catch (error) { console.warn('Rejected workbench event', channel); } });
  }
};
trustedIpc.handle('reader:indexes-list', (_event, bookId: string) => listReadingIndexes(bookId));
trustedIpc.handle('reader:indexes-remove', (_event, bookId: string, id: string) => removeReadingIndex(bookId, id));
trustedIpc.handle('extensions:list', event => extensions.list(event.sender.id));
trustedIpc.handle('extensions:attach', (event, attachment: string) => extensions.attach(event.sender, attachment));
trustedIpc.handle('extensions:enable', (_event, id: string, enabled: boolean) => extensions.setEnabled(id, enabled));
trustedIpc.handle('extensions:install', event => extensions.install(BrowserWindow.fromWebContents(event.sender)!));
trustedIpc.handle('extensions:remove', (_event, id: string) => extensions.remove(id));
trustedIpc.handle('extensions:reload', (_event, id: string) => extensions.reload(id));
trustedIpc.handle('extensions:open-directory', (_event, id?: string) => extensions.openDirectory(id));
trustedIpc.handle('extensions:invoke', (event, runtimeId: string, command: string, args: unknown, context?: CommandInvocation) => extensions.invoke(event.sender, runtimeId, command, args, context));
trustedIpc.on('extensions:message', (event, message: ExtensionMessage) => extensions.send(event.sender, message));
trustedIpc.handle('appearance:get', event => { assertTrustedSender(event); return appearance.get(); });
trustedIpc.handle('appearance:save', (event, input: AppearancePreferences, generation?: number) => { assertTrustedSender(event); return appearance.save(input, generation); });
trustedIpc.handle('appearance:refresh', event => { assertTrustedSender(event); return appearance.refresh(); });
trustedIpc.handle('appearance:reset', event => { assertTrustedSender(event); return appearance.reset(); });
trustedIpc.handle('appearance:open-directory', async event => {
  assertTrustedSender(event);
  const error = await shell.openPath(appearance.directory);
  if (error) throw new Error(error);
});
trustedIpc.handle('appearance:create', async event => {
  assertTrustedSender(event);
  const result = await appearance.create();
  const error = await shell.openPath(result.path);
  if (error) throw new Error('主题已创建，但无法打开目录：' + error);
  return result.snapshot;
});
trustedIpc.handle('appearance:import', async event => {
  const sender = assertTrustedSender(event);
  const owner = BrowserWindow.fromWebContents(sender)!;
  const selection = await dialog.showOpenDialog(owner, { title: '导入主题', properties: ['openFile'], filters: [{ name: '主题清单', extensions: ['json'] }] });
  if (selection.canceled || !selection.filePaths[0]) return null;
  return appearance.import(selection.filePaths[0]);
});

function eventOwner(webContents: WebContents) {
  return {
    webContentsId: webContents.id,
    emit(event: ConversationEvent) {
      if (!webContents.isDestroyed()) {
        webContents.send('conversation:event', event);
      }
    }
  };
}

trustedIpc.handle('reader:focus-get', (event) => {
  const sender = assertTrustedSender(event);
  return readerFocus.get(sender.id)!.getState();
});
trustedIpc.handle('reader:focus-set', (event, enabled: boolean) => {
  const sender = assertTrustedSender(event);
  if (typeof enabled !== 'boolean') throw new Error('无效的专注模式请求');
  return readerFocus.get(sender.id)!.setEnabled(enabled);
});
trustedIpc.handle('ocr:page-get', (event, key: OcrPageKey) => {
  assertTrustedSender(event);
  validateOcrPageKey(key);
  return getOcrPage(key);
});
trustedIpc.handle('ocr:recognize', (event, input: RecognizePageInput) => {
  const sender = assertTrustedSender(event);
  return recognizePage(input, sender.id, (progress) => {
    if (!sender.isDestroyed()) sender.send('ocr:progress', progress);
  });
});
trustedIpc.handle('ocr:cancel', (event, requestId?: string) => {
  const sender = assertTrustedSender(event);
  cancelOcr(sender.id, requestId);
});

trustedIpc.handle('document:open', async (_event, requestedPath?: string) => {
  let pathResult = requestedPath;
  if (!pathResult) {
    const owner = BrowserWindow.fromWebContents(_event.sender);
    const selection = owner
      ? await dialog.showOpenDialog(owner, {
          properties: ['openFile'],
          filters: [{ name: 'Books', extensions: ['pdf', 'epub'] }]
        })
      : await dialog.showOpenDialog({
          properties: ['openFile'],
          filters: [{ name: 'Books', extensions: ['pdf', 'epub'] }]
        });
    pathResult = selection.canceled ? '' : selection.filePaths[0] ?? '';
  }

  if (!pathResult) {
    return null;
  }

  return readDocument(pathResult);
});

trustedIpc.handle('document:recent-list', async () => listRecentDocuments(8));

trustedIpc.handle('document:recent-open', async (_event, id: string) => {
  const recentDocument = getRecentDocumentById(id);
  if (!recentDocument) {
    return null;
  }

  try {
    return await readDocument(recentDocument.path);
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error) {
      return null;
    }
    throw error;
  }
});

trustedIpc.handle('reader:state-get', async (event, documentFingerprint: string) => {
  assertTrustedSender(event);
  readingWriter.flush(undefined, documentFingerprint);
  return getReadingState(documentFingerprint);
});

trustedIpc.handle('reader:state-save', async (event, input: SaveReadingStateInput) => {
  const sender = assertTrustedSender(event);
  return readingWriter.save(sender.id, input);
});
trustedIpc.on('reader:state-stage', (event, input: SaveReadingStateInput) => {
  try { readingWriter.stage(assertTrustedSender(event).id, input); }
  catch (error) { if (!event.sender.isDestroyed()) event.sender.send('reader:state-error', error instanceof Error ? error.message : '阅读位置保存失败'); }
});
trustedIpc.handle('book:index-chunks', async (event, chunks: DocumentChunkInput[]) => {
  assertTrustedSender(event);
  if (!Array.isArray(chunks) || chunks.length === 0 || !chunks.some((chunk) => chunk.text?.trim())) throw new Error('未提取到文字，无法建立索引');
  const documentFingerprint = chunks[0]?.documentFingerprint;
  if (!documentFingerprint || chunks.some((chunk) => chunk.documentFingerprint !== documentFingerprint)) {
    throw new Error('Invalid document index payload');
  }
  replaceDocumentChunks(documentFingerprint, chunks);
});

trustedIpc.handle('book:search', async (event, input: BookSearchInput) => {
  assertTrustedSender(event);
  const result = await getDocumentKnowledge().search(input.documentFingerprint, input.query, input.limit);
  return result.results.map(hit => ({ ...hit, documentFingerprint: hit.bookId }));
});

trustedIpc.handle('book:index-consent', async (event, input: BookIndexConsentInput) => {
  assertTrustedSender(event);
  saveBookIndexStatus(input.documentFingerprint, input.allowed ? 'building' : 'declined');
});

trustedIpc.handle('book:index-status', async (event, documentFingerprint: string) => {
  assertTrustedSender(event);
  return getBookIndexStatus(documentFingerprint);
});

trustedIpc.handle('book:index-reset', async (event, documentFingerprint: string) => {
  assertTrustedSender(event);
  resetBookIndexStatus(documentFingerprint);
});

trustedIpc.handle('anchor:save', async (_event, draft: AnchorDraft) => {
  const anchor = createAnchor(draft);
  saveAnchor(anchor);
  return anchor;
});

trustedIpc.handle('anchor:list-by-document', async (_event, documentId: string) => {
  return getAnchorsByDocumentId(documentId);
});

trustedIpc.handle('anchor:delete', async (_event, input: DeleteAnchorInput) => {
  deleteAnchor(input.anchorId);
});

trustedIpc.handle('note:save', async (_event, input: SaveNoteInput) => {
  return saveNote(input.anchorId, input.body);
});

trustedIpc.handle('note:list-by-anchor-ids', async (_event, anchorIds: string[]) => {
  return getNotesByAnchorIds(anchorIds);
});

trustedIpc.handle('ai:settings-get', async (event) => {
  assertTrustedSender(event);
  return getSettings();
});

trustedIpc.handle('ai:settings-save', async (event, input: SaveAiSettingsInput) => {
  assertTrustedSender(event);
  return saveSettings(input);
});

trustedIpc.handle('conversation:open', async (event, context: ConversationContext) => {
  const sender = assertTrustedSender(event);
  return await openConversation(context, eventOwner(sender));
});

trustedIpc.handle('conversation:resume', (event, input: ResumeConversationInput) => {
  const sender = assertTrustedSender(event);
  return resumeConversation(input, eventOwner(sender));
});

trustedIpc.handle('conversation:list-by-document', async (event, input: ListConversationSessionsInput) => {
  const sender = assertTrustedSender(event);
  return listConversationSessions(input.documentFingerprint, sender.id);
});

trustedIpc.handle('conversation:send', async (event, input: SendConversationInput) => {
  const sender = assertTrustedSender(event);
  await sendConversationMessage(input.conversationId, input.content, eventOwner(sender), input.readingContext, input.images, input.readingPosition);
});

trustedIpc.handle('conversation:resolve-agent-task', (event, input: { taskId: string; approved: boolean }) => {
  const sender = assertTrustedSender(event);
  resolveAgentTask(input.taskId, input.approved, sender.id);
});

trustedIpc.handle('conversation:save-note', (event, input: SaveConversationNoteInput) => {
  const sender = assertTrustedSender(event);
  return saveConversationNote(input, sender.id);
});

trustedIpc.handle('voice:start', async (event) => {
  const sender = assertTrustedSender(event);
  await voiceSessions.start(sender.id, (voiceEvent) => {
    if (!sender.isDestroyed()) sender.send('voice:event', voiceEvent);
  });
});

trustedIpc.handle('voice:chunk', async (event, audio: ArrayBuffer) => {
  const sender = assertTrustedSender(event);
  voiceSessions.push(sender.id, audio);
});

trustedIpc.handle('voice:stop', async (event) => {
  const sender = assertTrustedSender(event);
  voiceSessions.stop(sender.id);
});

trustedIpc.handle('conversation:abort', async (event, conversationId: string) => {
  const sender = assertTrustedSender(event);
  abortConversation(conversationId, sender.id);
});

trustedIpc.handle('conversation:abandon-ephemeral', async (event, conversationId: string) => {
  const sender = assertTrustedSender(event);
  await abandonEphemeralConversation(conversationId, sender.id);
});

trustedIpc.handle('conversation:confirm-note', async (event, input: ConfirmNoteProposalInput) => {
  const sender = assertTrustedSender(event);
  return confirmNoteProposal(input, sender.id);
});

trustedIpc.handle('conversation:discard-note', async (event, proposalId: string) => {
  const sender = assertTrustedSender(event);
  discardNoteProposal(proposalId, sender.id);
});

trustedIpc.handle('conversation:finalize-ephemeral', async (event, input: FinalizeEphemeralInput) => {
  const sender = assertTrustedSender(event);
  return await finalizeEphemeral(input, sender.id);
});

trustedIpc.handle('conversation:discard', async (event, conversationId: string) => {
  const sender = assertTrustedSender(event);
  await discardConversation(conversationId, sender.id);
});

trustedIpc.handle('note:delete', async (_event, noteId: string) => {
  await deleteNoteEntry(noteId);
});

trustedIpc.handle('conversation:delete-session', async (event, conversationId: string) => {
  const sender = assertTrustedSender(event);
  await deleteConversationSession(conversationId, sender.id);
});

trustedIpc.handle('anchor:delete-cascade', async (event, input: DeleteAnchorInput) => {
  const sender = assertTrustedSender(event);
  await deleteAnchorCascade(input.anchorId, sender.id);
});


}
