import { parentPort } from 'node:worker_threads';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import { ocrPageFromResult } from './geometry';
import type { RecognizePageInput } from '../../shared';

let engine: Worker | null = null;
let report = (_phase: 'preparing' | 'recognizing', _progress: number) => {};
const unzip = promisify(gunzip);

async function prepareLanguages(directory: string) {
  await fs.mkdir(directory, { recursive: true });
  for (const language of ['chi_sim', 'eng']) {
    const target = path.join(directory, `${language}.traineddata`);
    try { if ((await fs.stat(target)).size > 100_000) continue; } catch { /* Download below. */ }
    const response = await fetch(`https://cdn.jsdelivr.net/npm/@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`识别资源下载失败（${response.status}），请稍后重试`);
    const compressed = Buffer.from(await response.arrayBuffer());
    if (compressed.length > 16 * 1024 * 1024) throw new Error('识别资源大小异常');
    const data = await unzip(compressed, { maxOutputLength: 32 * 1024 * 1024 });
    if (data.length < 100_000) throw new Error('识别资源不完整，请重试');
    const temporary = `${target}.partial-${process.pid}`;
    await fs.writeFile(temporary, data);
    await fs.rename(temporary, target);
  }
}

parentPort!.on('message', async ({ input, cachePath }: { input: RecognizePageInput; cachePath: string }) => {
  const progress = (phase: 'preparing' | 'recognizing', value: number) => parentPort!.postMessage({ type: 'progress', phase, progress: Math.max(0, Math.min(1, value || 0)) });
  report = progress;
  try {
    progress('preparing', 0);
    if (!engine) {
      await prepareLanguages(cachePath);
      let rejectInitialization: (error: Error) => void = () => {};
      const failed = new Promise<never>((_resolve, reject) => { rejectInitialization = reject; });
      engine = await Promise.race([createWorker(['eng', 'chi_sim'], OEM.LSTM_ONLY, {
        cachePath, langPath: cachePath, gzip: false, cacheMethod: 'readOnly',
        logger: (event) => report(event.status === 'recognizing text' ? 'recognizing' : 'preparing', event.progress),
        errorHandler: (error) => rejectInitialization(new Error(String(error)))
      }), failed]);
      await engine.setParameters({ tessedit_pageseg_mode: PSM.AUTO, user_defined_dpi: '200' });
    }
    const image = Buffer.from(input.image);
    progress('recognizing', 0);
    const { data } = await engine.recognize(image, {}, { text: true, blocks: true });
    const result = ocrPageFromResult(input, data, image.readUInt32BE(16), image.readUInt32BE(20));
    parentPort!.postMessage({ type: 'result', result });
  } catch (error) {
    parentPort!.postMessage({ type: 'error', error: error instanceof Error ? error.message : String(error) });
  }
});
