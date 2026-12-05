import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { OcrPage, OcrProgress } from '../../shared';

export type PdfText = { text: string; source: 'native' | 'ocr' | 'empty'; ocr?: OcrPage };
export type OcrActivity = { requestId: string; pageIndex: number; phase: 'rendering' | OcrProgress['phase']; progress: number };
const aborted = () => Object.assign(new Error('文字识别已取消'), { name: 'AbortError' });

export function usePdfText(pdf: PDFDocumentProxy | null, fingerprint: string | undefined) {
  const session = useMemo(() => ({ pdf, fingerprint, disposed: false, loaded: new Map<number, Promise<PdfText>>(), jobs: new Map<number, Promise<PdfText>>(), requests: new Set<string>(), probes: new Set<string>(), requestPages: new Map<string, number>(), cancelled: new Set<string>(), renderTask: null as ReturnType<PDFPageProxy['render']> | null }), [pdf, fingerprint]);
  const current = useRef(session);
  current.current = session;
  const [snapshot, setSnapshot] = useState<{ session: typeof session; pages: Record<number, OcrPage>; texts: Record<number, PdfText> }>({ session, pages: {}, texts: {} });
  const [activity, setActivity] = useState<OcrActivity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const failedPage = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const valid = useCallback(() => !session.disposed && current.current === session, [session]);
  const publish = useCallback((index: number, text: PdfText) => {
    if (!valid()) return;
    setSnapshot((prior) => {
      const base = prior.session === session ? prior : { session, pages: {}, texts: {} };
      return { session, pages: text.ocr ? { ...base.pages, [index]: text.ocr } : base.pages, texts: { ...base.texts, [index]: text } };
    });
  }, [session, valid]);

  const load = useCallback((index: number): Promise<PdfText> => {
    const existing = session.loaded.get(index);
    if (existing) return existing;
    const promise = (async (): Promise<PdfText> => {
      if (!pdf || !fingerprint || !valid()) throw aborted();
      if (window.shuding.readKnowledgePage) {
        const requestId = crypto.randomUUID(); session.probes.add(requestId);
        try {
          const page = await window.shuding.readKnowledgePage({ bookId: fingerprint, pageIndex: index, ocr: false, requestId });
          if (!valid()) throw aborted();
          const result: PdfText = { text: page.text, source: page.source, ocr: page.ocr }; publish(index, result); return result;
        } finally { session.probes.delete(requestId); }
      }
      const page = await pdf.getPage(index + 1);
      const content = await page.getTextContent();
      const text = content.items.map((item) => 'str' in item ? item.str : '').join(' ').replace(/\s+/g, ' ').trim();
      if (!valid()) throw aborted();
      const ocr = text ? null : await window.shuding.getOcrPage?.({ documentFingerprint: fingerprint, pageIndex: index });
      if (!valid()) throw aborted();
      const result: PdfText = text ? { text, source: 'native' } : ocr ? { text: ocr.text, source: 'ocr', ocr } : { text: '', source: 'empty' };
      publish(index, result);
      return result;
    })().catch((failure) => { if (session.loaded.get(index) === promise) session.loaded.delete(index); throw failure; });
    session.loaded.set(index, promise);
    return promise;
  }, [pdf, fingerprint, session, publish, valid]);

  const recognize = useCallback((index: number, force = false): Promise<PdfText> => {
    const existing = session.jobs.get(index);
    if (existing) return existing;
    const promise = (async (): Promise<PdfText> => {
      if (!pdf || !fingerprint || !valid()) throw aborted();
      const saved = await load(index);
      if (!valid()) throw aborted();
      if (!force && saved.source !== 'empty') return saved;
      if (window.shuding.readKnowledgePage) {
        const requestId = crypto.randomUUID(); session.requests.add(requestId); session.requestPages.set(requestId, index); failedPage.current = index;
        setActivity({ requestId, pageIndex: index, phase: 'queued', progress: 0 }); setError(null); setNotice(null);
        try {
          const page = await window.shuding.readKnowledgePage({ bookId: fingerprint, pageIndex: index, force, requestId });
          if (!valid() || session.cancelled.has(requestId)) throw aborted();
          const result: PdfText = { text: page.text, source: page.source, ocr: page.ocr }; session.loaded.set(index, Promise.resolve(result)); publish(index, result);
          if (!page.text.trim()) setNotice('本页未识别到文字'); return result;
        } catch (failure) {
          if (valid() && !session.cancelled.has(requestId)) setError(failure instanceof Error ? failure.message : '文字识别失败，请重试');
          if (session.cancelled.has(requestId)) throw aborted(); throw failure;
        } finally { session.requests.delete(requestId); session.requestPages.delete(requestId); session.cancelled.delete(requestId); if (valid()) setActivity(current => current?.requestId === requestId ? null : current); }
      }
      if (session.requests.size) throw new Error('正在识别其他书页，请稍后再试');
      const requestId = crypto.randomUUID();
      session.requests.add(requestId);
      failedPage.current = index;
      setActivity({ requestId, pageIndex: index, phase: 'rendering', progress: 0 });
      setError(null);
      setNotice(null);
      const canvas = document.createElement('canvas');
      try {
        const page = await pdf.getPage(index + 1);
        if (!valid() || session.cancelled.has(requestId)) throw aborted();
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(3, 2600 / Math.max(base.width, base.height)) });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('无法准备识别图像');
        const task = page.render({ canvasContext: context, viewport, background: '#ffffff' });
        session.renderTask = task;
        await task.promise;
        session.renderTask = null;
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('无法生成识别图像')), 'image/png'));
        const image = await blob.arrayBuffer();
        if (!valid() || session.cancelled.has(requestId)) throw aborted();
        const ocr = await window.shuding.recognizePage({ documentFingerprint: fingerprint, pageIndex: index, requestId, image, force });
        if (!valid() || session.cancelled.has(requestId)) throw aborted();
        const result: PdfText = { text: ocr.text, source: 'ocr', ocr };
        session.loaded.set(index, Promise.resolve(result));
        publish(index, result);
        setNotice(ocr.words.length ? null : '本页未识别到文字');
        return result;
      } catch (failure) {
        if (valid() && !session.cancelled.has(requestId)) setError(failure instanceof Error ? failure.message : '文字识别失败，请重试');
        if (session.cancelled.has(requestId)) throw aborted();
        throw failure;
      } finally {
        canvas.width = canvas.height = 0;
        session.renderTask = null;
        session.requests.delete(requestId);
        session.cancelled.delete(requestId);
        if (valid()) setActivity(null);
      }
    })().finally(() => session.jobs.delete(index));
    session.jobs.set(index, promise);
    return promise;
  }, [pdf, fingerprint, session, load, publish, valid]);

  const read = useCallback(async (index: number, allowOcr = false) => {
    const text = await load(index);
    return text.source === 'empty' && allowOcr ? recognize(index) : text;
  }, [load, recognize]);

  const cancel = useCallback(() => {
    if (!session.requests.size) return;
    for (const id of session.requests) { session.cancelled.add(id); if (window.shuding.cancelKnowledgeRead) void window.shuding.cancelKnowledgeRead(id); else void window.shuding.cancelOcr?.(id); }
    session.renderTask?.cancel();
    setNotice('已取消识别');
  }, [session]);
  const clearError = useCallback(() => { setError(null); setNotice(null); }, []);

  useEffect(() => {
    // React StrictMode replays setup/cleanup on the same memoized session.
    session.disposed = false;
    setActivity(null); setError(null); setNotice(null);
    const unsubscribe = window.shuding.subscribeOcrProgress?.((event) => {
      if (valid() && session.requests.has(event.requestId)) setActivity({ requestId: event.requestId, pageIndex: event.pageIndex, phase: event.phase, progress: event.progress });
    });
    const offKnowledge = window.shuding.subscribeKnowledgeStatus?.(event => {
      if (!valid() || event.bookId !== fingerprint || event.pageIndex === undefined) return;
      if (event.phase === 'indexing' && session.loaded.has(event.pageIndex) && !session.jobs.has(event.pageIndex)) { session.loaded.delete(event.pageIndex); void load(event.pageIndex).catch(() => {}); }
      const requestId = [...session.requestPages].find(([, index]) => index === event.pageIndex)?.[0];
      if (requestId && event.phase && ['queued','rendering','preparing','recognizing'].includes(event.phase)) setActivity({ requestId, pageIndex: event.pageIndex, phase: event.phase as OcrActivity['phase'], progress: event.progress ?? 0 });
    });
    return () => {
      session.disposed = true;
      session.renderTask?.cancel();
      for (const id of [...session.requests, ...session.probes]) { session.cancelled.add(id); if (window.shuding.cancelKnowledgeRead) void window.shuding.cancelKnowledgeRead(id); else void window.shuding.cancelOcr?.(id); }
      unsubscribe?.();
      offKnowledge?.();
      session.loaded.clear();
    };
  }, [session, valid, fingerprint, load]);

  return { pages: snapshot.session === session ? snapshot.pages : {}, texts: snapshot.session === session ? snapshot.texts : {}, activity, error, notice, load, read, recognize, retry: () => recognize(failedPage.current, true), cancel, clearError };
}
