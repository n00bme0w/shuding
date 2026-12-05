import type { Page } from 'tesseract.js';
import type { OcrPage, OcrPageKey, OcrWord } from '../../shared';
import { ocrWordsText } from '../../shared';

export function ocrPageFromResult(key: OcrPageKey, data: Pick<Page, 'blocks' | 'confidence'>, width: number, height: number): OcrPage {
  const words: OcrWord[] = [];
  let lineIndex = 0;
  for (const block of data.blocks ?? []) for (const paragraph of block.paragraphs ?? []) for (const line of paragraph.lines ?? []) {
    for (const word of line.words ?? []) {
      const { x0, y0, x1, y1 } = word.bbox;
      if (![x0, y0, x1, y1].every(Number.isFinite) || !word.text.trim()) continue;
      const x = Math.max(0, Math.min(1, x0 / width));
      const y = Math.max(0, Math.min(1, y0 / height));
      const right = Math.max(x, Math.min(1, x1 / width));
      const bottom = Math.max(y, Math.min(1, y1 / height));
      if (right <= x || bottom <= y) continue;
      words.push({ text: word.text.trim(), rect: { x, y, width: right - x, height: bottom - y }, confidence: Math.max(0, Math.min(100, word.confidence || 0)), line: lineIndex });
    }
    lineIndex += 1;
  }
  return { documentFingerprint: key.documentFingerprint, pageIndex: key.pageIndex, version: 1, text: ocrWordsText(words), words, confidence: data.confidence || 0, languages: 'chi_sim+eng', width, height, createdAt: new Date().toISOString() };
}
