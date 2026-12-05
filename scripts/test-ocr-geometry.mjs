import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInThisContext } from 'node:vm';
import ts from 'typescript';

function loadSource(file, require = () => {}) {
  const compiled = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInThisContext(`(function(require, exports) { ${compiled}\n})`)(require, exports);
  return exports;
}
const shared = loadSource('../src/shared/ocr.ts');
const { ocrPageFromResult } = loadSource('../src/main/ocr/geometry.ts', () => shared);
const word = (text, line = 0) => ({ text, line, rect: { x: 0, y: 0, width: 0.1, height: 0.1 }, confidence: 95 });

test('OCR preserves Chinese punctuation, English word spacing and line breaks', () => {
  assert.equal(shared.ocrWordsText([word('数值'), word('分析'), word('。'), word('Next', 1), word('page', 1), word('.', 1)]), '数值分析。\nNext page.');
});

test('OCR geometry normalizes boxes and rejects invalid words without retaining the input image', () => {
  const key = { documentFingerprint: 'scan', pageIndex: 3, image: new ArrayBuffer(100), requestId: 'transient' };
  const result = ocrPageFromResult(key, { confidence: 94, blocks: [{ paragraphs: [{ lines: [{ words: [
    { text: 'Reading', confidence: 95, bbox: { x0: 100, y0: 200, x1: 400, y1: 240 } },
    { text: 'invalid', confidence: 20, bbox: { x0: NaN, y0: 0, x1: 2, y1: 2 } },
    { text: '   ', confidence: 80, bbox: { x0: 0, y0: 0, x1: 2, y1: 2 } },
    { text: 'edge', confidence: 101, bbox: { x0: 900, y0: 1900, x1: 1100, y1: 2100 } }
  ] }] }] }] }, 1000, 2000);
  assert.equal(result.words.length, 2);
  assert.deepEqual(result.words[0].rect, { x: 0.1, y: 0.1, width: 0.30000000000000004, height: 0.01999999999999999 });
  assert.equal(result.words[1].rect.x + result.words[1].rect.width, 1);
  assert.equal(result.words[1].confidence, 100);
  assert.equal(result.image, undefined);
  assert.equal(result.requestId, undefined);
  assert.equal(result.pageIndex, 3);
});
