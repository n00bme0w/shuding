import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { app } from 'electron';
import { getOcrPage, saveOcrPage } from '../../db/store';
import type { OcrPage, OcrPageKey, OcrProgress, RecognizePageInput } from '../../shared';

let worker: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let queue = Promise.resolve();
let pending = 0;
const jobs = new Map<string, AbortController>();
const cancelled = () => new Error('文字识别已取消');

export function validateOcrPageKey(key: OcrPageKey) {
  if (!key || typeof key.documentFingerprint !== 'string' || key.documentFingerprint.length > 160 || !key.documentFingerprint.trim() || !Number.isInteger(key.pageIndex) || key.pageIndex < 0 || key.pageIndex > 100_000) throw new Error('无效的书页');
}

export function validateOcrImage(input: RecognizePageInput) {
  validateOcrPageKey(input);
  if (typeof input.requestId !== 'string' || !/^[\w-]{1,100}$/.test(input.requestId)) throw new Error('无效的识别请求');
  if (!(input.image instanceof ArrayBuffer) || input.image.byteLength < 24 || input.image.byteLength > 24 * 1024 * 1024) throw new Error('识别图像大小不正确');
  const image = Buffer.from(input.image);
  if (image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('识别图像必须为 PNG');
  const width = image.readUInt32BE(16), height = image.readUInt32BE(20);
  if (!width || !height || width > 5000 || height > 5000 || width * height > 12_000_000) throw new Error('识别图像尺寸过大');
}

function retireWorker() {
  clearTimeout(idleTimer);
  const previous = worker;
  worker = null;
  if (previous) void previous.terminate();
}

function run(input: RecognizePageInput, signal: AbortSignal, emit: (progress: OcrProgress) => void): Promise<OcrPage> {
  if (signal.aborted) return Promise.reject(cancelled());
  clearTimeout(idleTimer);
  worker ??= new Worker(new URL('./ocrWorker.js', import.meta.url));
  const instance = worker;
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (error?: Error, page?: OcrPage) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      instance.removeListener('message', message);
      instance.removeListener('error', crashed);
      instance.removeListener('exit', exited);
      if (error) { retireWorker(); reject(error); }
      else {
        idleTimer = setTimeout(retireWorker, 60_000);
        idleTimer.unref();
        resolve(page!);
      }
    };
    const abort = () => finish(cancelled());
    const crashed = (error: Error) => finish(error);
    const exited = () => finish(new Error('文字识别进程已停止，请重试'));
    const message = (event: { type: string; phase: OcrProgress['phase']; progress: number; result: OcrPage; error: string }) => {
      if (event.type === 'progress') emit({ documentFingerprint: input.documentFingerprint, pageIndex: input.pageIndex, requestId: input.requestId, phase: event.phase, progress: event.progress });
      else if (event.type === 'result') finish(undefined, event.result);
      else if (event.type === 'error') finish(new Error(event.error));
    };
    const timeout = setTimeout(() => finish(new Error('文字识别超时，请重试')), 150_000);
    signal.addEventListener('abort', abort, { once: true });
    instance.on('message', message);
    instance.once('error', crashed);
    instance.once('exit', exited);
    try { instance.postMessage({ input, cachePath: path.join(app.getPath('userData'), 'ocr-languages') }); }
    catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
  });
}

export async function recognizePage(input: RecognizePageInput, owner: number, emit: (progress: OcrProgress) => void): Promise<OcrPage> {
  validateOcrImage(input);
  const cached = !input.force && getOcrPage(input);
  if (cached) return cached;
  if (pending >= 4) throw new Error('正在识别其他书页，请稍后重试');
  const id = `${owner}:${input.requestId}`;
  if (jobs.has(id)) throw new Error('重复的识别请求');
  const controller = new AbortController();
  jobs.set(id, controller);
  pending += 1;
  emit({ documentFingerprint: input.documentFingerprint, pageIndex: input.pageIndex, requestId: input.requestId, phase: 'queued', progress: 0 });
  const operation = queue.then(async () => {
    try {
      const page = await run(input, controller.signal, emit);
      if (controller.signal.aborted) throw cancelled();
      saveOcrPage(page);
      return page;
    } finally { pending -= 1; jobs.delete(id); }
  });
  queue = operation.then(() => {}, () => {});
  return operation;
}

export function cancelOcr(owner: number, requestId?: string) {
  for (const [id, controller] of jobs) if (id.startsWith(`${owner}:`) && (!requestId || id === `${owner}:${requestId}`)) controller.abort();
}

export function stopOcr() {
  for (const controller of jobs.values()) controller.abort();
  retireWorker();
}
