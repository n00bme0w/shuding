import type { KnowledgeDocument, KnowledgePage, KnowledgeHit, KnowledgeStatus } from '../../shared/knowledge';
export type StoredChunk = { id: string; bookId: string; pageIndex: number; chunkIndex: number; text: string; revision: string; start: number; end: number };
export interface DocumentProcessor {
  describe(bookId: string, signal: AbortSignal): Promise<KnowledgeDocument>;
  page(bookId: string, pageIndex: number, options: { force?: boolean; ocr?: boolean }, signal: AbortSignal): Promise<Omit<KnowledgePage, 'revision' | 'updatedAt'>>;
  dispose(): void;
}
export interface KnowledgeRepository {
  getDocument(bookId: string): KnowledgeDocument | null;
  putDocument(document: KnowledgeDocument): void;
  getPage(bookId: string, pageIndex: number): KnowledgePage | null;
  putPage(page: Omit<KnowledgePage, 'revision' | 'updatedAt'>): KnowledgePage;
  getStatus(bookId: string): KnowledgeStatus | null;
  putStatus(status: KnowledgeStatus): void;
  prepared(bookId: string): number;
  statistics(bookId: string): { prepared: number; indexed: number; chunks: number };
  pageSummaries(bookId: string): Array<{ pageIndex: number; revision: string; characters: number }>;
  chunks(bookId: string): StoredChunk[];
  lexical(bookId: string, query: string, limit: number): KnowledgeHit[];
  vectorCount(bookId: string, profile: string): number;
  missingVectors(bookId: string, profile: string, limit: number): StoredChunk[];
  putVectors(profile: string, chunks: StoredChunk[], vectors: number[][]): void;
  nearest(bookId: string, profile: string, vector: number[], limit: number): Promise<KnowledgeHit[]>;
}
export interface EmbeddingProvider {
  start(): Promise<string | null>;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}
