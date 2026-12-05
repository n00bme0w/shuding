import type { Rect } from './models';

export type OcrPageKey = { documentFingerprint: string; pageIndex: number };
export type OcrWord = { text: string; rect: Rect; confidence: number; line: number };
export type OcrPage = OcrPageKey & {
  version: 1;
  text: string;
  words: OcrWord[];
  confidence: number;
  languages: string;
  width: number;
  height: number;
  createdAt: string;
};
export type RecognizePageInput = OcrPageKey & {
  requestId: string;
  image: ArrayBuffer;
  force?: boolean;
};
export type OcrProgress = OcrPageKey & {
  requestId: string;
  phase: 'queued' | 'preparing' | 'recognizing';
  progress: number;
};
export type ReaderFocusState = { enabled: boolean; fullscreen: boolean };

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
export function ocrWordSeparator(word: OcrWord, next?: OcrWord): string {
  if (!next || word.line !== next.line) return '\n';
  if ((cjk.test(word.text.at(-1) ?? '') && cjk.test(next.text[0] ?? '')) || /^[，。！？；：、）】》,.!?;:)]/.test(next.text)) return '';
  return ' ';
}

export function ocrWordsText(words: OcrWord[]): string {
  return words.map((word, index) => word.text + ocrWordSeparator(word, words[index + 1])).join('').trim();
}
