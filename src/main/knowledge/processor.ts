import { app, BrowserWindow, ipcMain, session } from 'electron';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DocumentProcessor } from '../../features/knowledge/contracts';
import { assertIdentity, registerIdentity } from '../../infrastructure/electron/identities';
import { getKnowledgeSource } from '../../db/repositories/knowledge';
import { getOcrPage } from '../../db/repositories/ocr';
import { cancelOcr, recognizePage, validateOcrPageKey } from '../ocr/service';
import { CONTENT_PROFILE, knowledgeCancelled, type KnowledgeDocument, type KnowledgePage, type KnowledgePhase, type KnowledgeProcessorCommand, type KnowledgeProcessorResponse } from '../../shared/knowledge';
import type { OcrPageKey, RecognizePageInput } from '../../shared/ocr';

const directory = path.dirname(fileURLToPath(import.meta.url));
type Pending = { command: KnowledgeProcessorCommand; resolve(value: KnowledgeProcessorResponse): void; reject(error: Error): void; cleanup(): void };
export class ElectronDocumentProcessor implements DocumentProcessor {
  private window: BrowserWindow | undefined;
  private starting: Promise<BrowserWindow> | undefined;
  private loaded: string[] = [];
  private pending = new Map<string, Pending>();
  private idle: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  constructor(private report: (bookId: string, pageIndex: number, phase: KnowledgePhase, progress?: number) => void) {
    ipcMain.on('knowledge:processor-response', (event, value: KnowledgeProcessorResponse) => {
      try { assertIdentity(event, 'document-runtime'); } catch { return; }
      if (event.sender !== this.window?.webContents || !value || typeof value.id !== 'string') return;
      const pending = this.pending.get(value.id); if (!pending) return;
      pending.cleanup();
      if (value.error) pending.reject(new Error(String(value.error).slice(0, 1000)));
      else {
        this.loaded = [...this.loaded.filter(id => id !== pending.command.bookId), pending.command.bookId].slice(-2);
        pending.resolve(value);
      }
      this.armIdle();
    });
    ipcMain.handle('knowledge:processor-cache', (event, key: OcrPageKey) => { this.assertRequest(event, key); validateOcrPageKey(key); return getOcrPage(key); });
    ipcMain.handle('knowledge:processor-ocr', (event, input: RecognizePageInput) => {
      const pending = this.assertRequest(event, input);
      if (input.requestId !== pending.command.id) throw new Error('识别请求不匹配');
      this.report(input.documentFingerprint, input.pageIndex, 'rendering');
      return recognizePage(input, event.sender.id, progress => this.report(input.documentFingerprint, input.pageIndex, progress.phase, progress.progress));
    });
  }
  private assertRequest(event: Parameters<typeof assertIdentity>[0], key: OcrPageKey) {
    assertIdentity(event, 'document-runtime');
    const pending = [...this.pending.values()].find(item => item.command.bookId === key?.documentFingerprint && item.command.pageIndex === key?.pageIndex);
    if (!pending || event.sender !== this.window?.webContents) throw new Error('文档处理请求已失效');
    return pending;
  }
  private async ensureWindow() {
    if (this.closed) throw knowledgeCancelled();
    clearTimeout(this.idle);
    if (this.window && !this.window.isDestroyed()) { if (this.starting) return this.starting; return this.window; }
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const source = process.env.VITE_DEV_SERVER_URL ? new URL('knowledge.html', process.env.VITE_DEV_SERVER_URL).href : new URL('../renderer/knowledge.html', import.meta.url).href;
      const isolated = session.fromPartition('document-knowledge', { cache: false });
      isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false)); isolated.setPermissionCheckHandler(() => false);
      isolated.webRequest.onBeforeRequest((request, callback) => {
        const url = new URL(request.url), allowed = new URL(source);
        callback({ cancel: !(url.protocol === 'blob:' || (allowed.protocol === 'file:' ? url.protocol === 'file:' && url.pathname.startsWith(path.dirname(allowed.pathname) + '/') : url.origin === allowed.origin)) });
      });
      const window = new BrowserWindow({ show: false, webPreferences: { preload: path.join(directory, '../preload/knowledge.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, session: isolated, devTools: false, spellcheck: false } });
      this.window = window; registerIdentity(window.webContents, { role: 'document-runtime', source });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); window.webContents.on('will-navigate', event => event.preventDefault());
      window.webContents.on('render-process-gone', () => { if (this.window === window) this.retire(new Error('文档处理进程已退出，可重试')); });
      window.once('closed', () => { if (this.window === window) this.retire(new Error('文档处理实例已关闭')); });
      await window.loadURL(source);
      if (this.closed || window.isDestroyed() || this.window !== window) throw knowledgeCancelled();
      return window;
    })();
    try { return await this.starting; } catch (error) { this.retire(error instanceof Error ? error : new Error(String(error))); throw error; } finally { this.starting = undefined; }
  }
  private async request(bookId: string, type: 'describe' | 'page', pageIndex: number | undefined, options: { force?: boolean; ocr?: boolean }, signal: AbortSignal) {
    if (signal.aborted || this.closed) throw knowledgeCancelled();
    const source = getKnowledgeSource(bookId); if (!source) throw new Error('书籍源文件不可用，请重新打开这本书');
    const window = await this.ensureWindow();
    let data: ArrayBuffer | undefined;
    if (!this.loaded.includes(bookId)) {
      const bytes = await fs.readFile(source.path);
      if (createHash('sha256').update(bytes).digest('hex') !== bookId) throw new Error('书籍文件内容已经改变，请重新打开');
      data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    }
    if (signal.aborted || this.closed || window.isDestroyed() || this.window !== window) throw knowledgeCancelled();
    const command: KnowledgeProcessorCommand = { id: randomUUID(), type, bookId, kind: source.kind, data, pageIndex, ...options };
    return new Promise<KnowledgeProcessorResponse>((resolve, reject) => {
      const abort = () => {
        cleanup(); if (!window.isDestroyed()) { window.webContents.send('knowledge:processor-command', { type: 'cancel', id: command.id }); cancelOcr(window.webContents.id, command.id); } reject(knowledgeCancelled()); this.armIdle();
      };
      const timer = setTimeout(() => { abort(); }, 190000);
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); this.pending.delete(command.id); };
      this.pending.set(command.id, { command, resolve, reject, cleanup }); signal.addEventListener('abort', abort, { once: true });
      window.webContents.send('knowledge:processor-command', command);
    });
  }
  async describe(bookId: string, signal: AbortSignal): Promise<KnowledgeDocument> {
    const result = await this.request(bookId, 'describe', undefined, {}, signal); if (!result.document) throw new Error('无法读取文档结构');
    const source = getKnowledgeSource(bookId); return { ...result.document, title: result.document.title === 'PDF' ? source?.name ?? 'PDF' : result.document.title, profile: CONTENT_PROFILE };
  }
  async page(bookId: string, pageIndex: number, options: { force?: boolean; ocr?: boolean }, signal: AbortSignal): Promise<Omit<KnowledgePage, 'revision' | 'updatedAt'>> {
    const result = await this.request(bookId, 'page', pageIndex, options, signal); if (!result.page) throw new Error('无法读取书页'); return result.page;
  }
  private armIdle() { clearTimeout(this.idle); if (!this.pending.size && !this.closed) { this.idle = setTimeout(() => this.retire(), 60000); this.idle.unref(); } }
  private retire(error = new Error('文档处理实例已释放')) {
    clearTimeout(this.idle); const window = this.window; this.window = undefined; this.loaded = [];
    for (const pending of this.pending.values()) { pending.cleanup(); pending.reject(error); }
    if (window && !window.isDestroyed()) { cancelOcr(window.webContents.id); window.destroy(); }
  }
  dispose() { this.closed = true; this.retire(); }
}
