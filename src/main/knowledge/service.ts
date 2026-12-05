import { knowledgeRepository } from '../../db/repositories/knowledge';
import { DocumentKnowledgeService } from '../../features/knowledge/service';
import { workbenchWindows } from '../../infrastructure/electron/identities';
import { embedTexts, prepareEmbeddingProfile } from '../embedding/service';
import { ElectronDocumentProcessor } from './processor';

let service: DocumentKnowledgeService | undefined;
export function getDocumentKnowledge() {
  if (!service) {
    const processor = new ElectronDocumentProcessor((bookId, pageIndex, phase, progress) => service?.report(bookId, pageIndex, phase, progress));
    service = new DocumentKnowledgeService(knowledgeRepository, processor, { start: prepareEmbeddingProfile, embed: embedTexts });
    service.subscribe(status => { for (const window of workbenchWindows()) if (!window.webContents.isDestroyed()) window.webContents.send('knowledge:status', status); });
  }
  return service;
}
export function stopDocumentKnowledge() { service?.dispose(); }
