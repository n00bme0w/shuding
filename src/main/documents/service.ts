import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { upsertRecentDocument } from '../../db/store';
import type { DocumentKind, OpenedDocument } from '../../shared';
function detectDocumentKind(filePath: string, data: Uint8Array): DocumentKind {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.epub') return 'epub';
  // EPUB is a ZIP container. Keep extension as the fallback for malformed files;
  // renderer validation will provide the user-facing parse error.
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b) return 'epub';
  return 'pdf';
}

export async function readDocument(requestedPath: string): Promise<OpenedDocument> {
  const data = await fs.readFile(requestedPath);
  const fingerprint = createHash('sha256').update(data).digest('hex');
  const kind = detectDocumentKind(requestedPath, data);
  const document = {
    id: randomUUID(),
    fingerprint,
    name: path.basename(requestedPath),
    kind,
    data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
  };
  upsertRecentDocument({
    path: path.resolve(requestedPath),
    name: document.name,
    fingerprint: document.fingerprint,
    kind,
    title: undefined,
    author: undefined
  });
  return document;
}
