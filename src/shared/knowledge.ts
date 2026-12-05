import type { OcrPage, OcrPageKey, RecognizePageInput } from './ocr';
import type { DocumentKind } from './document-models';

export const CONTENT_PROFILE = 'structured-text-v1';
export type KnowledgeSection = { id: string; title: string; level: number; startPage: number; endPage: number; inferred?: boolean };
export type KnowledgeDocument = { bookId: string; kind: DocumentKind; title: string; pageCount: number; labels?: string[]; sections: KnowledgeSection[]; profile: string };
export type KnowledgePage = { bookId: string; pageIndex: number; text: string; source: 'native' | 'ocr' | 'empty'; revision: string; updatedAt: string; ocr?: OcrPage; label?: string; locator?: string };
export type KnowledgePhase = 'queued' | 'extracting' | 'rendering' | 'preparing' | 'recognizing' | 'indexing' | 'embedding';
export type KnowledgeStatus = { bookId: string; total: number; prepared: number; indexed: number; failedPages: number[]; state: 'idle' | 'running' | 'paused' | 'completed' | 'error'; phase?: KnowledgePhase; pageIndex?: number; progress?: number; error?: string; semantic: { state: 'unavailable' | 'pending' | 'building' | 'ready' | 'partial'; indexed: number; total: number; profile?: string; error?: string } };
export type KnowledgeReadInput = { bookId: string; pageIndex: number; force?: boolean; ocr?: boolean; requestId?: string };
export type KnowledgeEvidence = { bookId: string; pageIndex: number; revision: string; offset: number; end: number; characters: number; label?: string; locator?: string };
export type KnowledgeRange = { bookId: string; startPage: number; endPage?: number; offset?: number; characters?: number };
export type KnowledgePassage = KnowledgeEvidence & { text: string; source: KnowledgePage['source']; nextOffset?: number };
export type KnowledgeRangeResult = { document: KnowledgeDocument; pages: KnowledgePassage[]; coverage: KnowledgeStatus; requested: { startPage: number; endPage: number }; complete: boolean; nextPage?: number };
export type KnowledgeHit = { id: string; bookId: string; pageIndex: number; chunkIndex: number; text: string; revision: string; score: number; method: 'lexical' | 'semantic' | 'hybrid' };
export type KnowledgeSearchResult = { results: KnowledgeHit[]; coverage: KnowledgeStatus; strategy: 'lexical' | 'hybrid' };
export type KnowledgeProcessorCommand = { id: string; type: 'describe' | 'page'; bookId: string; kind: DocumentKind; data?: ArrayBuffer; pageIndex?: number; force?: boolean; ocr?: boolean };
export type KnowledgeProcessorEvent = KnowledgeProcessorCommand | { id: string; type: 'cancel' } | { id: string; type: 'close' };
export type KnowledgeProcessorResponse = { id: string; document?: Omit<KnowledgeDocument, 'profile'>; page?: Omit<KnowledgePage, 'revision' | 'updatedAt'>; error?: string };
export type KnowledgeProcessorBridge = { subscribe(listener: (event: KnowledgeProcessorEvent) => void): void; respond(response: KnowledgeProcessorResponse): void; cached(key: OcrPageKey): Promise<OcrPage | null>; recognize(input: RecognizePageInput): Promise<OcrPage> };

/** Paragraph-aware windows retain physical page positions and source offsets. */
export function knowledgeChunks(text: string, maximum = 1000, overlap = 140): Array<{ text: string; start: number; end: number }> {
  const chunks: Array<{ text: string; start: number; end: number }> = [], line = String.fromCharCode(10);
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maximum);
    if (end < text.length) {
      const tail = text.slice(start + Math.floor(maximum * .55), end);
      const boundary = Math.max(tail.lastIndexOf(line + line), tail.lastIndexOf('。'), tail.lastIndexOf('. '), tail.lastIndexOf(line));
      if (boundary >= 0) end = start + Math.floor(maximum * .55) + boundary + 1;
    }
    const value = text.slice(start, end);
    if (value.trim()) chunks.push({ text: value, start, end });
    if (end === text.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}
export function assertKnowledgeBookId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 160) throw new Error('无效的书籍');
}
export const knowledgeCancelled = () => Object.assign(new Error('内容读取已取消'), { name: 'AbortError' });
