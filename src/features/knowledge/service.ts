import { PriorityTaskQueue } from '../../platform/tasks/priority-queue';
import { CONTENT_PROFILE, knowledgeCancelled, assertKnowledgeBookId, type KnowledgeDocument, type KnowledgeEvidence, type KnowledgeHit, type KnowledgePage, type KnowledgeRange, type KnowledgeRangeResult, type KnowledgeReadInput, type KnowledgeSearchResult, type KnowledgeStatus } from '../../shared/knowledge';
import type { DocumentProcessor, EmbeddingProvider, KnowledgeRepository } from './contracts';

export class DocumentKnowledgeService {
  private queue = new PriorityTaskQueue();
  private semanticQueue = new PriorityTaskQueue();
  private preparations = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  private listeners = new Set<(status: KnowledgeStatus) => void>();
  private semanticProfile: string | null | undefined;
  private closed = false;
  constructor(readonly repository: KnowledgeRepository, private processor: DocumentProcessor, private embeddings: EmbeddingProvider) {}
  subscribe(listener: (status: KnowledgeStatus) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  status(bookId: string): KnowledgeStatus {
    assertKnowledgeBookId(bookId);
    const document = this.repository.getDocument(bookId), saved = this.repository.getStatus(bookId);
    const { prepared, indexed, chunks } = this.repository.statistics(bookId);
    const profile = this.semanticProfile ?? saved?.semantic.profile;
    const vectors = profile ? this.repository.vectorCount(bookId, profile) : 0;
    const semantic: KnowledgeStatus['semantic'] = { state: profile ? vectors === chunks && chunks ? 'ready' : vectors ? 'partial' : 'pending' : 'unavailable', indexed: vectors, total: chunks, profile, error: saved?.semantic.error };
    if (this.semanticProfile === null || saved?.semantic.state === 'unavailable') semantic.state = 'unavailable';
    if (saved?.semantic.state === 'building' && this.preparations.has(bookId)) semantic.state = 'building';
    const state = saved?.state === 'running' && !this.preparations.has(bookId) ? 'paused' : saved?.state ?? 'idle';
    return { bookId, total: document?.pageCount ?? 0, prepared, indexed, failedPages: saved?.failedPages ?? [], state, ...(state === 'running' ? { phase: saved?.phase, pageIndex: saved?.pageIndex, progress: saved?.progress } : {}), error: saved?.error, semantic };
  }
  private update(bookId: string, patch: Partial<KnowledgeStatus>) {
    if (this.closed) return;
    const status = { ...this.status(bookId), ...patch };
    this.repository.putStatus(status); for (const listener of this.listeners) listener(status);
  }
  report(bookId: string, pageIndex: number, phase: KnowledgeStatus['phase'], progress?: number) {
    if (this.closed) return;
    const status = { ...this.status(bookId), phase, pageIndex, progress };
    for (const listener of this.listeners) listener(status);
  }
  async describe(bookId: string, signal?: AbortSignal): Promise<KnowledgeDocument> {
    assertKnowledgeBookId(bookId);
    if (signal?.aborted || this.closed) throw knowledgeCancelled();
    const existing = this.repository.getDocument(bookId); if (existing) return existing;
    return this.queue.schedule('describe:' + bookId, async work => {
      const document = await this.processor.describe(bookId, work);
      if (work.aborted || this.closed) throw knowledgeCancelled();
      if (!Number.isInteger(document.pageCount) || document.pageCount < 1 || document.pageCount > 100000) throw new Error('文档页数无效');
      const result = { ...document, profile: CONTENT_PROFILE }; this.repository.putDocument(result); this.update(bookId, {}); return result;
    }, 0, signal);
  }
  async readPage(input: KnowledgeReadInput, options: { priority?: number; signal?: AbortSignal } = {}): Promise<KnowledgePage> {
    const document = await this.describe(input.bookId, options.signal);
    if (this.closed || options.signal?.aborted) throw knowledgeCancelled();
    if (!Number.isInteger(input.pageIndex) || input.pageIndex < 0 || input.pageIndex >= document.pageCount) throw new Error('页码超出文档范围');
    const saved = this.repository.getPage(input.bookId, input.pageIndex);
    if (saved && !input.force) return this.repository.putPage(saved);
    return this.queue.schedule('page:' + input.bookId + ':' + input.pageIndex + (input.ocr === false ? ':probe' : '') + (input.force ? ':force' : ''), async signal => {
      const cached = this.repository.getPage(input.bookId, input.pageIndex); if (cached && !input.force) return this.repository.putPage(cached);
      this.report(input.bookId, input.pageIndex, 'extracting');
      const page = await this.processor.page(input.bookId, input.pageIndex, { force: input.force, ocr: input.ocr !== false }, signal);
      if (signal.aborted || this.closed) throw knowledgeCancelled();
      if (page.bookId !== input.bookId || page.pageIndex !== input.pageIndex || typeof page.text !== 'string') throw new Error('文档处理结果不匹配');
      if (input.ocr === false && page.source === 'empty' && !page.ocr) return { ...page, revision: 'unprocessed', updatedAt: new Date().toISOString() };
      const result = this.repository.putPage(page);
      const lines = result.text.split(String.fromCharCode(10)).map(line => line.trim()).filter(Boolean).slice(0,6); const first = lines.some(line => /^(contents|table of contents|目录)$/i.test(line)) ? '' : lines.find(line => line.length < 90 && (/^第[一二三四五六七八九十百零〇0-9]+章/.test(line) || /^chapter[ .]*[0-9]+/i.test(line))) ?? '';
      const metadata = this.repository.getDocument(input.bookId)!;
      if ((!metadata.sections.length || metadata.sections.every(section => section.inferred)) && !!first) {
        const sections = [...metadata.sections.filter(section => section.startPage !== input.pageIndex + 1), { id: 'inferred-' + input.pageIndex, title: first, level: 1, startPage: input.pageIndex + 1, endPage: metadata.pageCount, inferred: true }].sort((a,b) => a.startPage - b.startPage);
        sections.forEach((section, index) => { section.endPage = (sections[index + 1]?.startPage ?? metadata.pageCount + 1) - 1; });
        this.repository.putDocument({ ...metadata, sections });
      }
      this.update(input.bookId, { phase: 'indexing', pageIndex: input.pageIndex, failedPages: this.status(input.bookId).failedPages.filter(index => index !== input.pageIndex) });
      return result;
    }, options.priority ?? 0, options.signal);
  }
  async prepare(bookId: string, semantic = true) {
    await this.describe(bookId);
    if (this.closed) throw knowledgeCancelled();
    const previous = this.preparations.get(bookId);
    if (previous) { if (!previous.controller.signal.aborted) return this.status(bookId); await previous.promise; if (this.preparations.has(bookId)) return this.status(bookId); }
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => this.runPreparation(bookId, semantic, controller.signal)).catch(error => {
      if (!this.closed) this.update(bookId, { state: controller.signal.aborted ? 'paused' : 'error', error: controller.signal.aborted ? undefined : String(error instanceof Error ? error.message : error) });
    }).finally(() => { if (this.preparations.get(bookId)?.controller === controller) this.preparations.delete(bookId); });
    // Preparation outlives the initiating IPC call. A persistence failure still
    // reaches explicit waiters without becoming an unhandled rejection.
    void promise.catch(() => {});
    this.preparations.set(bookId, { controller, promise }); this.update(bookId, { state: 'running', phase: 'extracting', error: undefined });
    return this.status(bookId);
  }
  private async runPreparation(bookId: string, semantic: boolean, signal: AbortSignal) {
    const document = await this.describe(bookId, signal), failures: number[] = [];
    for (let index = 0; index < document.pageCount; index++) {
      if (signal.aborted) throw knowledgeCancelled();
      this.update(bookId, { phase: 'extracting', pageIndex: index, progress: index / document.pageCount });
      try { await this.readPage({ bookId, pageIndex: index }, { priority: 20, signal }); }
      catch (error) { if (signal.aborted) throw error; failures.push(index); this.update(bookId, { error: error instanceof Error ? error.message : String(error) }); }
    }
    if (semantic && !signal.aborted) await this.prepareSemantic(bookId, signal);
    if (signal.aborted) throw knowledgeCancelled();
    this.update(bookId, { state: failures.length ? 'error' : 'completed', failedPages: failures, phase: undefined, progress: 1, error: failures.length ? failures.length + ' 页读取失败，可继续重试' : undefined });
  }
  private async prepareSemantic(bookId: string, signal: AbortSignal) {
    try {
      this.update(bookId, { phase: 'embedding' });
      const profile = await this.embeddings.start(); this.semanticProfile = profile;
      if (!profile || signal.aborted) { this.update(bookId, { semantic: { state: 'unavailable', indexed: 0, total: this.repository.chunks(bookId).length, error: profile ? undefined : '未安装语义模型，关键词检索可正常使用' } }); return; }
      this.update(bookId, { semantic: { ...this.status(bookId).semantic, state: 'building', profile, error: undefined } });
      while (!signal.aborted) {
        const chunks = this.repository.missingVectors(bookId, profile, 4); if (!chunks.length) break;
        const vectors = await this.semanticQueue.schedule('embed:' + bookId + ':' + chunks[0].id, work => this.embeddings.embed(chunks.map(chunk => chunk.text), work), 20, signal);
        if (signal.aborted || this.closed) throw knowledgeCancelled();
        this.repository.putVectors(profile, chunks, vectors); this.update(bookId, {});
      }
      this.update(bookId, { semantic: { ...this.status(bookId).semantic, state: 'ready', profile, error: undefined } });
    } catch (error) {
      if (signal.aborted) throw error;
      this.semanticProfile = null;
      this.update(bookId, { semantic: { ...this.status(bookId).semantic, state: 'unavailable', error: error instanceof Error ? error.message : String(error) } });
    }
  }
  pause(bookId: string) { this.preparations.get(bookId)?.controller.abort(); this.update(bookId, { state: 'paused' }); return this.status(bookId); }
  async waitForPreparation(bookId: string, signal?: AbortSignal) {
    const work = this.preparations.get(bookId)?.promise; if (!work) return this.status(bookId);
    if (signal?.aborted) throw knowledgeCancelled();
    await new Promise<void>((resolve, reject) => { const abort = () => { signal?.removeEventListener('abort', abort); reject(knowledgeCancelled()); }; signal?.addEventListener('abort', abort, { once: true }); void work.then(() => { signal?.removeEventListener('abort', abort); resolve(); }, error => { signal?.removeEventListener('abort', abort); reject(error); }); });
    if (this.closed) throw knowledgeCancelled();
    return this.status(bookId);
  }
  async readRange(input: KnowledgeRange, signal?: AbortSignal): Promise<KnowledgeRangeResult> {
    const document = await this.describe(input.bookId, signal), end = input.endPage ?? input.startPage;
    if (!Number.isInteger(input.startPage) || !Number.isInteger(end) || input.startPage < 1 || end < input.startPage || end > document.pageCount || end - input.startPage >= 8) throw new Error('每次可读取有效范围内连续 1–8 页');
    const offset = input.offset ?? 0, budget = input.characters ?? 10000;
    if (!Number.isInteger(offset) || offset < 0 || offset > 1000000 || (offset && end !== input.startPage) || !Number.isInteger(budget) || budget < 256 || budget > 16000) throw new Error('无效的取文游标或预算');
    const pages: KnowledgeRangeResult['pages'] = [], perPage = Math.min(8000, Math.floor(budget / (end-input.startPage+1)));
    for (let ordinal = input.startPage; ordinal <= end; ordinal++) {
      const page = await this.readPage({ bookId: input.bookId, pageIndex: ordinal - 1 }, { signal });
      const from = Math.min(offset, page.text.length), to = Math.min(page.text.length, from + perPage);
      pages.push({ bookId: page.bookId, pageIndex: page.pageIndex, revision: page.revision, text: page.text.slice(from, to), source: page.source, label: page.label, locator: page.locator, offset: from, end: to, characters: page.text.length, ...(to < page.text.length ? { nextOffset: to } : {}) });
    }
    return { document, pages, coverage: this.status(input.bookId), requested: { startPage: input.startPage, endPage: end }, complete: pages.every(page => page.offset === 0 && page.nextOffset === undefined) };
  }
  evidenceCoverage(bookId: string, evidence: KnowledgeEvidence[], startPage = 1, endPage = this.repository.getDocument(bookId)?.pageCount ?? 0) {
    const read: number[] = [], missing: number[] = [];
    const pages = new Map(this.repository.pageSummaries(bookId).map(page => [page.pageIndex, page]));
    for (let index = startPage - 1; index < endPage; index++) {
      const page = pages.get(index);
      const spans = evidence.filter(item => item.bookId === bookId && item.pageIndex === index && item.revision === page?.revision).sort((a,b) => a.offset - b.offset);
      let end = 0; for (const span of spans) { if (span.offset > end) break; end = Math.max(end, span.end); }
      (page && spans.length && end >= page.characters ? read : missing).push(index + 1);
    }
    return { startPage, endPage, fullyReadPages: read, missingPages: missing, complete: missing.length === 0 && endPage >= startPage };
  }
  async search(bookId: string, query: string, limit = 8, signal?: AbortSignal): Promise<KnowledgeSearchResult> {
    if (this.closed || signal?.aborted) throw knowledgeCancelled();
    assertKnowledgeBookId(bookId); if (typeof query !== 'string' || !query.trim() || query.length > 1000) throw new Error('检索词无效');
    const bounded = Math.max(1, Math.min(12, Math.floor(limit)));
    const lexical = this.repository.lexical(bookId, query, bounded * 2), coverage = this.status(bookId);
    let semantic: KnowledgeHit[] = [];
    if (this.semanticProfile !== null && coverage.semantic.profile && coverage.semantic.indexed) {
      try {
        const profile = this.semanticProfile ?? await this.embeddings.start(); this.semanticProfile = profile;
        if (profile && profile === coverage.semantic.profile) { const vectors = await this.semanticQueue.schedule('query:' + profile + ':' + query, work => this.embeddings.embed([query], work), 0, signal); semantic = await this.repository.nearest(bookId, profile, vectors[0], bounded * 2); }
      } catch (error) { if (signal?.aborted) throw knowledgeCancelled(); this.semanticProfile = null; this.update(bookId, { semantic: { ...coverage.semantic, state: 'unavailable', error: error instanceof Error ? error.message : String(error) } }); }
    }
    const fused = new Map<string, KnowledgeHit>();
    if (this.closed || signal?.aborted) throw knowledgeCancelled();
    for (const list of [lexical, semantic]) list.forEach((hit, index) => { const old = fused.get(hit.id); fused.set(hit.id, { ...hit, score: (old?.score ?? 0) + 1 / (60 + index + 1), method: old ? 'hybrid' : hit.method }); });
    return { results: [...fused.values()].sort((a,b) => b.score-a.score || a.pageIndex-b.pageIndex).slice(0, bounded), coverage: this.status(bookId), strategy: semantic.length ? 'hybrid' : 'lexical' };
  }
  dispose() {
    for (const [bookId, operation] of this.preparations) { operation.controller.abort(); this.update(bookId, { state: 'paused' }); }
    this.closed = true; this.queue.dispose(); this.semanticQueue.dispose(); this.processor.dispose(); this.listeners.clear();
  }
}
