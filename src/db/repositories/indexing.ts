import { randomUUID } from 'node:crypto';
import { getDb } from '../connection';


export type DocumentChunk = {
  id: string;
  documentFingerprint: string;
  pageIndex: number;
  chunkIndex: number;
  text: string;
};

export type BookIndexStatus = 'building' | 'ready' | 'declined' | 'missing';

export function getBookIndexStatus(documentFingerprint: string): BookIndexStatus {
  const database = getDb();
  const row = database.prepare('select status from bookIndexes where documentFingerprint = @documentFingerprint').get({ documentFingerprint }) as { status: Exclude<BookIndexStatus, 'missing'> } | undefined;
  return row?.status ?? 'missing';
}

export function saveBookIndexStatus(documentFingerprint: string, status: Exclude<BookIndexStatus, 'missing'>, chunkCount = 0) {
  const database = getDb();
  database.prepare(`
    insert into bookIndexes (documentFingerprint, status, chunkCount, updatedAt)
    values (@documentFingerprint, @status, @chunkCount, @updatedAt)
    on conflict(documentFingerprint) do update set status = excluded.status, chunkCount = excluded.chunkCount, updatedAt = excluded.updatedAt
  `).run({ documentFingerprint, status, chunkCount, updatedAt: new Date().toISOString() });
}

export function resetBookIndexStatus(documentFingerprint: string) {
  const database = getDb();
  database.prepare('delete from bookIndexes where documentFingerprint = @documentFingerprint').run({ documentFingerprint });
}

/**
 * A renderer-side index build can be interrupted when Electron is closed.
 * Never leave that book looking permanently "building" on the next launch.
 * Remove any partial rows and let the normal consent flow start a clean build.
 */
export function recoverInterruptedBookIndexes() {
  const database = getDb();
  const interrupted = database.prepare(
    `select documentFingerprint from bookIndexes where status = 'building'`
  ).all() as Array<{ documentFingerprint: string }>;
  if (interrupted.length === 0) return;

  database.transaction(() => {
    for (const { documentFingerprint } of interrupted) {
      const knowledge = database.prepare('select metadataJson from documentKnowledge where bookId=?').get(documentFingerprint) as {metadataJson:string|null}|undefined;
      if (knowledge?.metadataJson) {
        const count = (database.prepare('select count(*) as n from documentChunks where documentFingerprint=?').get(documentFingerprint) as {n:number}).n;
        if (count) saveBookIndexStatus(documentFingerprint,'ready',count); else resetBookIndexStatus(documentFingerprint);
        continue;
      }
      database.prepare(
        `delete from documentChunksFts
         where rowid in (select rowid from documentChunks where documentFingerprint = @documentFingerprint)`
      ).run({ documentFingerprint });
      database.prepare('delete from documentChunks where documentFingerprint = @documentFingerprint').run({ documentFingerprint });
      database.prepare('delete from bookIndexes where documentFingerprint = @documentFingerprint').run({ documentFingerprint });
    }
  })();
}

export type BookSearchResult = DocumentChunk & { score: number };

export function replaceDocumentChunks(documentFingerprint: string, chunks: Array<Omit<DocumentChunk, 'id'>>) {
  const database = getDb();
  const insert = database.prepare(`
    insert into documentChunks (id, documentFingerprint, pageIndex, chunkIndex, text, createdAt)
    values (@id, @documentFingerprint, @pageIndex, @chunkIndex, @text, @createdAt)
  `);
  const insertFts = database.prepare('insert into documentChunksFts(rowid, text) select rowid, text from documentChunks where id = @id');
  database.transaction(() => {
    database.prepare('delete from documentChunksFts where rowid in (select rowid from documentChunks where documentFingerprint = @documentFingerprint)').run({ documentFingerprint });
    database.prepare('delete from documentChunks where documentFingerprint = @documentFingerprint').run({ documentFingerprint });
    const createdAt = new Date().toISOString();
    for (const chunk of chunks) {
      const id = randomUUID();
      insert.run({ id, ...chunk, createdAt });
      insertFts.run({ id });
    }
    saveBookIndexStatus(documentFingerprint, 'ready', chunks.length);
  })();
}

function searchTerms(query: string) {
  const banned = String.fromCharCode(34) + '()*:^{}[]';
  const words = query.replaceAll(String.fromCharCode(10),' ').trim().split(' ').map(term => [...term].filter(character => !banned.includes(character)).join('')).filter(Boolean);
  const result = new Set(words.slice(0,16));
  for (const run of query.match(/[㐀-鿿]+/g) ?? []) for (const size of [3,2]) for (let index=0;index+size<=run.length;index++) { if (result.size < 40) result.add(run.slice(index,index+size)); }
  return [...result];
}

export function searchDocumentChunks(documentFingerprint: string, query: string, limit = 8): BookSearchResult[] {
  const database = getDb(), bounded = Math.max(1,Math.min(40,Math.floor(limit))), terms = searchTerms(query);
  if (!terms.length) return [];
  const quote = String.fromCharCode(34), sqlQuote = String.fromCharCode(39);
  const match = terms.map(term => quote + term + quote).join(' OR ');
  const ftsRows = database.prepare('select c.id,c.documentFingerprint,c.pageIndex,c.chunkIndex,c.text,bm25(documentChunksFts) as score from documentChunksFts join documentChunks c on c.rowid=documentChunksFts.rowid where documentChunksFts match @match and c.documentFingerprint=@documentFingerprint order by score asc limit @limit').all({match,documentFingerprint,limit:bounded*4}) as BookSearchResult[];
  const parameters = Object.fromEntries(terms.map((term,index)=>['term'+index,'%'+term.replaceAll('!','!!').replaceAll('%','!%').replaceAll('_','!_')+'%']));
  const conditions = terms.map((_,index)=>'text like @term'+index+' escape '+sqlQuote+'!'+sqlQuote);
  const ranking = terms.map((_,index)=>'(case when '+conditions[index]+' then '+Math.min(12,terms[index].length)+' else 0 end)').join('+');
  const likeRows = database.prepare('select id,documentFingerprint,pageIndex,chunkIndex,text,0 as score from documentChunks where documentFingerprint=@documentFingerprint and ('+conditions.join(' or ')+') order by ('+ranking+') desc,pageIndex asc,chunkIndex asc limit @limit').all({documentFingerprint,limit:bounded*4,...parameters}) as BookSearchResult[];
  const candidates = new Map<string,BookSearchResult>();
  for (const row of [...ftsRows,...likeRows]) {
    const normalized=row.text.toLowerCase(), full=query.trim().toLowerCase();
    const exact=normalized.includes(full)?100:0, matches=terms.reduce((sum,term)=>sum+(normalized.includes(term.toLowerCase())?Math.min(12,term.length):0),0);
    const ftsRank=ftsRows.findIndex(hit=>hit.id===row.id);
    candidates.set(row.id,{...row,score:-(exact+matches+(ftsRank>=0?1/(1+ftsRank):0))});
  }
  return [...candidates.values()].sort((a,b)=>a.score-b.score||a.pageIndex-b.pageIndex||a.chunkIndex-b.chunkIndex).slice(0,bounded);
}
