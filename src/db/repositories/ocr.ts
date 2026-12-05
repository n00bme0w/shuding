import { getDb } from '../connection';
import { syncKnowledgeOcr } from './knowledge';

import type { OcrPage, OcrPageKey } from '../../shared';

export function getOcrPage(key: OcrPageKey): OcrPage | null {
  const row = getDb().prepare('select resultJson from ocrPages where documentFingerprint = ? and pageIndex = ?').get(key.documentFingerprint, key.pageIndex) as { resultJson: string } | undefined;
  if (!row) return null;
  try {
    const result = JSON.parse(row.resultJson) as OcrPage;
    return result.version === 1 && Array.isArray(result.words) && typeof result.text === 'string' ? result : null;
  } catch { return null; } // A damaged cache must not prevent reading or retrying OCR.
}

export function saveOcrPage(page: OcrPage): void {
  const database = getDb();
  database.transaction(() => {
    database.prepare(`insert into ocrPages (documentFingerprint, pageIndex, resultJson, updatedAt)
    values (@documentFingerprint, @pageIndex, @resultJson, @updatedAt)
    on conflict(documentFingerprint, pageIndex) do update set resultJson = excluded.resultJson, updatedAt = excluded.updatedAt`)
    .run({ documentFingerprint: page.documentFingerprint, pageIndex: page.pageIndex, resultJson: JSON.stringify(page), updatedAt: page.createdAt });
    syncKnowledgeOcr(page);
  })();
}
