import { ipcMain } from 'electron';
import { assertIdentity } from '../../infrastructure/electron/identities';
import { assertKnowledgeBookId, type KnowledgeReadInput, type KnowledgeRange } from '../../shared/knowledge';
import { getDocumentKnowledge } from './service';

export function registerKnowledgeIpc() {
  const reads = new Map<string, AbortController>();
  const key = (owner: number, requestId: string) => owner + ':' + requestId;
  ipcMain.handle('knowledge:document', (event, bookId: string) => { assertIdentity(event, 'workbench'); assertKnowledgeBookId(bookId); return getDocumentKnowledge().describe(bookId); });
  ipcMain.handle('knowledge:status', (event, bookId: string) => { assertIdentity(event, 'workbench'); return getDocumentKnowledge().status(bookId); });
  ipcMain.handle('knowledge:search', (event, input: { documentFingerprint: string; query: string; limit?: number }) => { assertIdentity(event, 'workbench'); return getDocumentKnowledge().search(input.documentFingerprint,input.query,input.limit); });
  ipcMain.handle('knowledge:prepare', (event, bookId: string, semantic = true) => { assertIdentity(event, 'workbench'); assertKnowledgeBookId(bookId); if (typeof semantic !== 'boolean') throw new Error('无效的准备选项'); return getDocumentKnowledge().prepare(bookId, semantic); });
  ipcMain.handle('knowledge:pause', (event, bookId: string) => { assertIdentity(event, 'workbench'); assertKnowledgeBookId(bookId); return getDocumentKnowledge().pause(bookId); });
  ipcMain.handle('knowledge:read', async (event, input: KnowledgeReadInput) => {
    assertIdentity(event, 'workbench');
    if (!input || (input.requestId !== undefined && (typeof input.requestId !== 'string' || input.requestId.length > 100))) throw new Error('无效的取文请求');
    const id = key(event.sender.id, input.requestId ?? ''), controller = new AbortController();
    if (input.requestId && reads.has(id)) throw new Error('重复的取文请求');
    if (input.requestId) reads.set(id, controller);
    const close = () => controller.abort(); event.sender.once('destroyed', close);
    try { return await getDocumentKnowledge().readPage(input, { signal: controller.signal, priority: input.ocr === false ? 10 : 0 }); }
    finally { if (reads.get(id) === controller) reads.delete(id); if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', close); }
  });
  ipcMain.handle('knowledge:range', (event, input: KnowledgeRange) => { assertIdentity(event, 'workbench'); return getDocumentKnowledge().readRange(input); });
  ipcMain.handle('knowledge:cancel-read', (event, requestId: string) => { assertIdentity(event, 'workbench'); if (typeof requestId === 'string') reads.get(key(event.sender.id, requestId))?.abort(); });
}
