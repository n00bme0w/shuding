import { createHash, randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { KnowledgeRepository, StoredChunk } from '../../features/knowledge/contracts';
import { CONTENT_PROFILE, knowledgeChunks, type KnowledgeDocument, type KnowledgePage, type KnowledgeStatus, type KnowledgeHit } from '../../shared/knowledge';
import type { OcrPage } from '../../shared/ocr';
import { getDb } from '../connection';
import { searchDocumentChunks } from './indexing';
import { saveBookIndexStatus } from './indexing';

function parse<T>(value: string | null | undefined): T | null { try { return value ? JSON.parse(value) as T : null; } catch { return null; } }
function getDocument(bookId: string) {
  const row = getDb().prepare('select metadataJson from documentKnowledge where bookId = ?').get(bookId) as { metadataJson: string } | undefined;
  const document = parse<KnowledgeDocument>(row?.metadataJson); return document?.profile === CONTENT_PROFILE ? document : null;
}
function getPage(bookId: string, pageIndex: number): KnowledgePage | null {
  const page = getDb().prepare('select bookId, pageIndex, text, source, revision, updatedAt, label, locator from documentPages where bookId = ? and pageIndex = ? and profile = ?').get(bookId, pageIndex, CONTENT_PROFILE) as KnowledgePage | undefined;
  if (!page) return null;
  if (page.source === 'ocr') { const row = getDb().prepare('select resultJson from ocrPages where documentFingerprint = ? and pageIndex = ?').get(bookId, pageIndex) as { resultJson: string } | undefined; page.ocr = parse<OcrPage>(row?.resultJson) ?? undefined; }
  return page;
}
function putPage(input: Omit<KnowledgePage, 'revision' | 'updatedAt'>): KnowledgePage {
  const database = getDb(), previous = getPage(input.bookId, input.pageIndex);
  const revision = createHash('sha256').update(JSON.stringify([CONTENT_PROFILE, input.source, input.text, input.ocr?.createdAt])).digest('hex');
  const hasIndex = !input.text.trim() || !!database.prepare('select 1 from documentChunks where documentFingerprint=? and pageIndex=? and sourceRevision=? limit 1').get(input.bookId,input.pageIndex,revision);
  if (previous?.revision === revision && hasIndex) return { ...previous, ...input };
  const page: KnowledgePage = { ...input, label: input.label ?? previous?.label, locator: input.locator ?? previous?.locator, revision, updatedAt: new Date().toISOString() };
  database.transaction(() => {
    database.prepare('insert into documentPages(bookId,pageIndex,profile,text,characters,source,revision,updatedAt,label,locator) values (@bookId,@pageIndex,@profile,@text,@characters,@source,@revision,@updatedAt,@label,@locator) on conflict(bookId,pageIndex) do update set profile=excluded.profile,text=excluded.text,characters=excluded.characters,source=excluded.source,revision=excluded.revision,updatedAt=excluded.updatedAt,label=excluded.label,locator=excluded.locator').run({ ...page, characters: page.text.length, profile: CONTENT_PROFILE, label: page.label ?? null, locator: page.locator ?? null });
    database.prepare('delete from documentChunksFts where rowid in (select rowid from documentChunks where documentFingerprint = ? and pageIndex = ?)').run(page.bookId, page.pageIndex);
    database.prepare('delete from documentChunks where documentFingerprint = ? and pageIndex = ?').run(page.bookId, page.pageIndex);
    const insert = database.prepare('insert into documentChunks(id,documentFingerprint,pageIndex,chunkIndex,text,createdAt,sourceRevision,startOffset,endOffset) values (@id,@bookId,@pageIndex,@chunkIndex,@text,@createdAt,@revision,@start,@end)');
    for (const [chunkIndex, chunk] of knowledgeChunks(page.text).entries()) {
      const id = randomUUID(); insert.run({ id, bookId: page.bookId, pageIndex: page.pageIndex, chunkIndex, text: chunk.text, createdAt: page.updatedAt, revision, start: chunk.start, end: chunk.end });
      database.prepare('insert into documentChunksFts(rowid,text) select rowid,text from documentChunks where id = ?').run(id);
    }
  })();
  return page;
}
const chunkColumns = 'c.id, c.documentFingerprint as bookId, c.pageIndex, c.chunkIndex, c.text, c.sourceRevision as revision, c.startOffset as start, c.endOffset as end';
export const knowledgeRepository: KnowledgeRepository = {
  getDocument, getPage, putPage,
  putDocument(document) { getDb().prepare('insert into documentKnowledge(bookId,metadataJson) values (?,?) on conflict(bookId) do update set metadataJson=excluded.metadataJson').run(document.bookId, JSON.stringify(document)); },
  getStatus(bookId) { const row = getDb().prepare('select statusJson from documentKnowledge where bookId = ?').get(bookId) as { statusJson: string } | undefined; return parse<KnowledgeStatus>(row?.statusJson); },
  putStatus(status) { getDb().prepare('insert into documentKnowledge(bookId,statusJson) values (?,?) on conflict(bookId) do update set statusJson=excluded.statusJson').run(status.bookId, JSON.stringify(status)); if (status.total && status.prepared >= status.total) saveBookIndexStatus(status.bookId,'ready',status.semantic.total); },
  prepared(bookId) { return (getDb().prepare('select count(*) as n from documentPages where bookId = ? and profile = ?').get(bookId, CONTENT_PROFILE) as { n: number }).n; },
  statistics(bookId) {
    const pages = getDb().prepare('select count(*) as prepared,coalesce(sum(case when length(trim(p.text))=0 or exists(select 1 from documentChunks c where c.documentFingerprint=p.bookId and c.pageIndex=p.pageIndex and c.sourceRevision=p.revision) then 1 else 0 end),0) as indexed from documentPages p where p.bookId=? and p.profile=?').get(bookId,CONTENT_PROFILE) as { prepared: number; indexed: number };
    const chunks = (getDb().prepare('select count(*) as n from documentChunks where documentFingerprint=?').get(bookId) as {n:number}).n; return { ...pages, chunks };
  },
  pageSummaries(bookId) { return getDb().prepare('select pageIndex,revision,characters from documentPages where bookId=? and profile=?').all(bookId,CONTENT_PROFILE) as Array<{pageIndex:number;revision:string;characters:number}>; },
  chunks(bookId) { return getDb().prepare('select '+chunkColumns+' from documentChunks c where c.documentFingerprint = ? order by c.pageIndex,c.chunkIndex').all(bookId) as StoredChunk[]; },
  lexical(bookId, query, limit) { return searchDocumentChunks(bookId, query, limit).map(row => ({ id: row.id, bookId, pageIndex: row.pageIndex, chunkIndex: row.chunkIndex, text: row.text, revision: getPage(bookId, row.pageIndex)?.revision ?? '', score: row.score, method: 'lexical' as const })); },
  vectorCount(bookId, profile) { return (getDb().prepare('select count(*) as n from documentVectors v join documentChunks c on c.id=v.chunkId where c.documentFingerprint=? and v.profile=?').get(bookId, profile) as { n: number }).n; },
  missingVectors(bookId, profile, limit) { return getDb().prepare('select '+chunkColumns+' from documentChunks c where c.documentFingerprint=? and not exists(select 1 from documentVectors v where v.chunkId=c.id and v.profile=?) order by c.pageIndex,c.chunkIndex limit ?').all(bookId, profile, limit) as StoredChunk[]; },
  putVectors(profile, chunks, vectors) {
    if (chunks.length !== vectors.length || vectors.some(vector => !vector.length || vector.some(value => !Number.isFinite(value))) || new Set(vectors.map(vector => vector.length)).size > 1) throw new Error('语义向量格式无效');
    getDb().transaction(() => {
      const insert = getDb().prepare('insert or replace into documentVectors(chunkId,profile,dimensions,vector) select ?,?,?,? where exists(select 1 from documentChunks where id=? and sourceRevision=?)');
      chunks.forEach((chunk, index) => { const data = Float32Array.from(vectors[index]); insert.run(chunk.id, profile, data.length, Buffer.from(data.buffer), chunk.id, chunk.revision); });
    })();
  },
  async nearest(bookId, profile, vector, limit) {
    const norm = Math.hypot(...vector); if (!norm || vector.some(value => !Number.isFinite(value))) throw new Error('查询向量无效');
    const rows = getDb().prepare('select '+chunkColumns+', v.vector from documentVectors v join documentChunks c on c.id=v.chunkId where c.documentFingerprint=? and v.profile=? and v.dimensions=?').all(bookId, profile, vector.length) as Array<StoredChunk & { vector: Buffer }>;
    const hits: KnowledgeHit[] = [];
    for (let at = 0; at < rows.length; at++) {
      const row = rows[at]; let dot = 0, magnitude = 0;
      for (let index = 0; index < vector.length; index++) { const value = row.vector.readFloatLE(index * 4); dot += value * vector[index]; magnitude += value * value; }
      if (magnitude) hits.push({ id: row.id, bookId, pageIndex: row.pageIndex, chunkIndex: row.chunkIndex, text: row.text, revision: row.revision, score: dot / (norm * Math.sqrt(magnitude)), method: 'semantic' });
      if (at % 128 === 127) await setImmediate();
    }
    return hits.sort((a,b) => b.score-a.score).slice(0, limit);
  }
};
export function getKnowledgeSource(bookId: string): { path: string; kind: 'pdf' | 'epub'; name: string } | null {
  return getDb().prepare('select path,kind,name from recentDocuments where fingerprint=?').get(bookId) as { path: string; kind: 'pdf' | 'epub'; name: string } | undefined ?? null;
}
export function syncKnowledgeOcr(page: OcrPage) { putPage({ bookId: page.documentFingerprint, pageIndex: page.pageIndex, text: page.text, source: 'ocr', ocr: page }); }
