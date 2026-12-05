import type { ReadingState, SaveReadingStateInput } from '../../shared';
import { getDb } from '../connection';

import { validateReadingState } from '../../shared';

export type StoredReadingState = {
  documentFingerprint: string;
  scale: number;
  currentPage: number;
  scrollTop: number;
  pageOffset: number | null;
  updatedAt: string;
  locationJson: string | null;
  pageCount: number | null;
};

export function saveReadingState(state: SaveReadingStateInput): ReadingState {
  state = validateReadingState(state);
  const database = getDb();
  const updatedAt = new Date().toISOString();
  database.prepare(
    `insert into readingStates (documentFingerprint, scale, currentPage, scrollTop, pageOffset, locationJson, pageCount, updatedAt)
     values (@documentFingerprint, @scale, @currentPage, @scrollTop, @pageOffset, @locationJson, @pageCount, @updatedAt)
     on conflict(documentFingerprint) do update set
       scale = excluded.scale,
       currentPage = excluded.currentPage,
       scrollTop = excluded.scrollTop,
       pageOffset = excluded.pageOffset,
       locationJson = coalesce(excluded.locationJson, readingStates.locationJson),
       pageCount = coalesce(excluded.pageCount, readingStates.pageCount),
       updatedAt = excluded.updatedAt`
  ).run({ ...state, pageOffset: state.pageOffset ?? null, locationJson: state.location ? JSON.stringify(state.location) : null, pageCount: state.pageCount ?? null, updatedAt });
  return getReadingState(state.documentFingerprint)!;
}

export function getReadingState(documentFingerprint: string): ReadingState | null {
  const row = getDb().prepare(
    'select documentFingerprint, scale, currentPage, scrollTop, pageOffset, locationJson, pageCount from readingStates where documentFingerprint = @documentFingerprint'
  ).get({ documentFingerprint }) as StoredReadingState | undefined;
  return row ? validateReadingState({
    documentFingerprint: row.documentFingerprint,
    scale: row.scale,
    currentPage: row.currentPage,
    scrollTop: row.scrollTop,
    ...(row.pageOffset === null ? {} : { pageOffset: row.pageOffset }),
    ...(row.locationJson ? { location: JSON.parse(row.locationJson) as ReadingState['location'] } : {}),
    ...(row.pageCount === null ? {} : { pageCount: row.pageCount })
  }) : null;
}
