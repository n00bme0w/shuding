import { randomUUID } from 'node:crypto';
import type { DocumentKind, RecentDocument } from '../../shared';
import { getDb } from '../connection';


type StoredRecentDocument = Omit<RecentDocument, 'unavailable'> & {
  path: string;
  kind: DocumentKind;
};

export function upsertRecentDocument(document: Omit<StoredRecentDocument, 'openedAt' | 'id'>) {
  const database = getDb();
  const openedAt = new Date().toISOString();
  const id = randomUUID();
  const params = { ...document, title: document.title ?? null, author: document.author ?? null };
  database.transaction(() => {
    const existing = database
      .prepare(
        `select id
         from recentDocuments
         where fingerprint = @fingerprint or path = @path
         order by openedAt desc
         limit 1`
      )
      .get(params) as { id: string } | undefined;

    if (existing) {
      database.prepare(
        `delete from recentDocuments
         where (path = @path or fingerprint = @fingerprint) and id != @id`
      ).run({ ...params, id: existing.id });
      database.prepare(
        `update recentDocuments
         set path = @path, name = @name, fingerprint = @fingerprint, kind = @kind, title = @title, author = @author, openedAt = @openedAt
         where id = @id`
      ).run({ id: existing.id, ...params, openedAt });
      return;
    }

    database.prepare(
      `insert into recentDocuments (id, path, name, fingerprint, kind, title, author, openedAt)
       values (@id, @path, @name, @fingerprint, @kind, @title, @author, @openedAt)`
    ).run({ id, ...params, openedAt });
  })();

  const saved = getRecentDocumentByFingerprint(document.fingerprint);
  return withoutPath(saved);
}

function withoutPath(document: StoredRecentDocument): RecentDocument {
  const { path: _path, ...safeDocument } = document;
  return safeDocument;
}

export function listRecentDocuments(limit: number): RecentDocument[] {
  const database = getDb();
  const boundedLimit = Math.max(0, Math.min(Math.floor(limit), 50));
  const rows = database
    .prepare(
      `select id, path, name, fingerprint, kind, title, author, openedAt
       from recentDocuments
       order by openedAt desc
       limit @limit`
    )
    .all({ limit: boundedLimit }) as StoredRecentDocument[];
  return rows.map(withoutPath);
}

export function getRecentDocumentById(id: string): StoredRecentDocument | null {
  const database = getDb();
  const row = database
    .prepare(
      `select id, path, name, fingerprint, kind, title, author, openedAt
       from recentDocuments
       where id = @id`
    )
    .get({ id }) as StoredRecentDocument | undefined;
  return row ?? null;
}

function getRecentDocumentByFingerprint(fingerprint: string): StoredRecentDocument {
  const database = getDb();
  const row = database
    .prepare(
      `select id, path, name, fingerprint, kind, title, author, openedAt
       from recentDocuments
       where fingerprint = @fingerprint`
    )
    .get({ fingerprint }) as StoredRecentDocument | undefined;
  if (!row) {
    throw new Error('Recent document was not persisted');
  }
  return row;
}
