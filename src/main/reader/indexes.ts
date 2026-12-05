import { readingIndexRepository } from '../../db/repositories/reading-index';
import { ReadingIndexService } from '../../features/reading-index/service';
import { workbenchWindows } from '../../infrastructure/electron/identities';
import type { ReadingNavigationInput } from '../../shared/reading-index';
const service = new ReadingIndexService(readingIndexRepository);
function changed(bookId: string) {
  for (const window of workbenchWindows()) if (!window.webContents.isDestroyed()) window.webContents.send('reader:indexes-changed', bookId);
}
export function listReadingIndexes(bookId: string) { return readingIndexRepository.list(bookId); }
export function removeReadingIndex(bookId: string, id: string) { readingIndexRepository.remove(bookId, id); changed(bookId); }
export function saveReadingNavigation(input: ReadingNavigationInput) {
  const result = service.execute(input); changed(result.documentFingerprint); return result;
}
