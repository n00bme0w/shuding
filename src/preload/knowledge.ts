import { contextBridge, ipcRenderer } from 'electron';
import type { KnowledgeProcessorEvent, KnowledgeProcessorResponse, KnowledgeProcessorBridge } from '../shared/knowledge';
import type { OcrPage, OcrPageKey, RecognizePageInput } from '../shared/ocr';

contextBridge.exposeInMainWorld('knowledgeProcessor', {
  subscribe(listener: (event: KnowledgeProcessorEvent) => void) { ipcRenderer.on('knowledge:processor-command', (_event, value: KnowledgeProcessorEvent) => listener(value)); },
  respond(response: KnowledgeProcessorResponse) { ipcRenderer.send('knowledge:processor-response', response); },
  cached: (key: OcrPageKey) => ipcRenderer.invoke('knowledge:processor-cache', key) as Promise<OcrPage | null>,
  recognize: (input: RecognizePageInput) => ipcRenderer.invoke('knowledge:processor-ocr', input) as Promise<OcrPage>
} satisfies KnowledgeProcessorBridge);
