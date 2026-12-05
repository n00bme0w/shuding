import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '../connection';
import { normalizeQuote } from '../../shared/text';
import type { ReadingIndex, ReadingIndexDraft } from '../../shared/reading-index';
import type { ReadingIndexRepository } from '../../features/reading-index/service';

type Row = Omit<ReadingIndex, 'position'> & { positionJson: string };
const hydrate = ({ positionJson, ...row }: Row): ReadingIndex => ({ ...row, quote: row.quote || undefined, position: JSON.parse(positionJson) });
function positionKey(draft: ReadingIndexDraft) {
  const position = draft.position, location = position.location;
  const target = location?.kind === 'epub'
    ? ['epub', location.spineIndex, location.href, location.cfi ?? location.progression]
    : ['pdf', location?.pageIndex ?? position.currentPage - 1, Math.round((location?.pageOffset ?? position.pageOffset ?? 0) * 10000)];
  return createHash('sha256').update(JSON.stringify([target, normalizeQuote(draft.quote ?? '')])).digest('hex');
}
export const readingIndexRepository: ReadingIndexRepository = {
  list(documentFingerprint) {
    return (getDb().prepare('select * from readingIndexes where documentFingerprint=? order by updatedAt desc, rowid desc').all(documentFingerprint) as Row[]).map(hydrate);
  },
  putMany(drafts) {
    const db = getDb();
    return db.transaction(() => drafts.map(draft => {
      const now = new Date().toISOString(), key = positionKey(draft);
      db.prepare('insert into readingIndexes(id,documentFingerprint,title,kind,positionKey,positionJson,quote,createdAt,updatedAt) values (@id,@documentFingerprint,@title,@kind,@positionKey,@positionJson,@quote,@createdAt,@updatedAt) on conflict(documentFingerprint,kind,positionKey) do update set title=excluded.title,positionJson=excluded.positionJson,quote=excluded.quote,updatedAt=excluded.updatedAt').run({
        ...draft, id: randomUUID(), positionKey: key, positionJson: JSON.stringify(draft.position), quote: draft.quote ?? null, createdAt: now, updatedAt: now
      });
      return hydrate(db.prepare('select * from readingIndexes where documentFingerprint=? and kind=? and positionKey=?').get(draft.documentFingerprint, draft.kind, key) as Row);
    }))();
  },
  remove(documentFingerprint, id) { getDb().prepare('delete from readingIndexes where documentFingerprint=? and id=?').run(documentFingerprint, id); }
};
