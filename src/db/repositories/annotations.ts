import { randomUUID } from 'node:crypto';
import type { Anchor, AnchorDraft, Note, Rect } from '../../shared';
import { getDb } from '../connection';


type StoredAnchor = Omit<Anchor, 'pageRect' | 'normalizedRect' | 'normalizedRects'> & {
  pageRect: string;
  normalizedRect: string;
  normalizedRects: string | null;
};

function isRect(value: unknown): value is Rect {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const rect = value as Record<string, unknown>;
  return (
    typeof rect.x === 'number' &&
    typeof rect.y === 'number' &&
    typeof rect.width === 'number' &&
    typeof rect.height === 'number'
  );
}

function parseRect(value: string, field: string): Rect {
  const parsed: unknown = JSON.parse(value);
  if (!isRect(parsed)) {
    throw new Error(`Invalid ${field} stored in anchors`);
  }
  return parsed;
}

function parseRects(value: string | null, field: string): Rect[] | undefined {
  if (value === null || value === '') {
    return undefined;
  }
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every(isRect)) {
    throw new Error(`Invalid ${field} stored in anchors`);
  }
  return parsed;
}

function hydrateAnchor(row: StoredAnchor): Anchor {
  const { normalizedRects, ...rest } = row;
  const rects = parseRects(normalizedRects, 'normalizedRects');
  return {
    ...rest,
    pageRect: parseRect(row.pageRect, 'pageRect'),
    normalizedRect: parseRect(row.normalizedRect, 'normalizedRect'),
    ...(rects ? { normalizedRects: rects } : {})
  };
}

export function saveAnchor(anchor: Anchor) {
  const database = getDb();
  database.prepare(
    `insert into anchors (
      id, documentId, pageIndex, kind, quote, normalizedQuote,
      pageRect, normalizedRect, normalizedRects, confidence, createdAt, updatedAt
    ) values (
      @id, @documentId, @pageIndex, @kind, @quote, @normalizedQuote,
      @pageRect, @normalizedRect, @normalizedRects, @confidence, @createdAt, @updatedAt
    )`
  ).run({
    ...anchor,
    pageRect: JSON.stringify(anchor.pageRect),
    normalizedRect: JSON.stringify(anchor.normalizedRect),
    normalizedRects: anchor.normalizedRects ? JSON.stringify(anchor.normalizedRects) : null,
    confidence: anchor.confidence ?? null
  });
}

export function deleteAnchor(anchorId: string) {
  const database = getDb();
  database.prepare('delete from anchors where id = @anchorId').run({ anchorId });
}

export function deleteNote(noteId: string) {
  const database = getDb();
  database.prepare('delete from notes where id = @noteId').run({ noteId });
}

export function getAnchorsByDocumentId(documentId: string): Anchor[] {
  const database = getDb();
  const rows = database
    .prepare(
      `select id, documentId, pageIndex, kind, quote, normalizedQuote, pageRect, normalizedRect, normalizedRects, confidence, createdAt, updatedAt
       from anchors
       where documentId = @documentId
       order by pageIndex asc, createdAt asc`
    )
    .all({ documentId }) as StoredAnchor[];

  return rows.map(hydrateAnchor);
}

export function getAnchorById(anchorId: string): Anchor | null {
  const database = getDb();
  const row = database
    .prepare(
      `select id, documentId, pageIndex, kind, quote, normalizedQuote, pageRect, normalizedRect, normalizedRects, confidence, createdAt, updatedAt
       from anchors
       where id = @anchorId`
    )
    .get({ anchorId }) as StoredAnchor | undefined;
  return row ? hydrateAnchor(row) : null;
}

export function createAnchor(draft: AnchorDraft): Anchor {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    ...draft,
    createdAt: now,
    updatedAt: now
  };
}

export function saveNote(anchorId: string, body: string): Note {
  const database = getDb();
  const now = new Date().toISOString();
  const note: Note = {
    id: randomUUID(),
    anchorId,
    body,
    createdAt: now,
    updatedAt: now
  };

  database.prepare(
    `insert into notes (id, anchorId, body, createdAt, updatedAt)
     values (@id, @anchorId, @body, @createdAt, @updatedAt)`
  ).run(note);

  return note;
}

export function getNotesByAnchorIds(anchorIds: string[]): Note[] {
  if (anchorIds.length === 0) {
    return [];
  }

  const database = getDb();
  const placeholders = anchorIds.map((_, index) => `@anchorId${index}`);
  const parameters = Object.fromEntries(
    anchorIds.map((anchorId, index) => [`anchorId${index}`, anchorId])
  );
  return database
    .prepare(
      `select id, anchorId, body, createdAt, updatedAt
       from notes
       where anchorId in (${placeholders.join(', ')})
       order by createdAt asc`
    )
    .all(parameters) as Note[];
}
