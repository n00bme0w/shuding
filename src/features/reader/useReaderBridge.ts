import { useEffect, useRef, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { OpenedDocument, EpubLocation } from '../../shared';
import type { PdfText } from '../../renderer/ui/usePdfText';
import type { EpubReaderHandle } from '../../renderer/ui/EpubReader';
import type { ReaderAdapter } from './session';
import { useWorkbench } from '../../workbench/react';
import type { ReaderSession, VisibleRegion } from '../../../packages/plugin-api';

type Input = { document: OpenedDocument | null; pdf: PDFDocumentProxy | null; currentPage: number; pageCount: number; epubLocation: EpubLocation | null; epubReaderRef: RefObject<EpubReaderHandle | null>; surfaceRef: RefObject<HTMLElement | null>; ready: boolean; texts: Record<number, PdfText>; navigate(page: number): void };
export function useReaderBridge(input: Input) {
  const workbench = useWorkbench(), current = useRef(input); current.current = input;
  useEffect(() => {
    let lastActivity = Date.now();
    const activity = () => { lastActivity = Date.now(); };
    const events = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart', 'focus', 'shuding:reader-activity'];
    for (const event of events) window.addEventListener(event, activity, { capture: true, passive: true });
    function session(): ReaderSession | null {
      const value = current.current, book = value.document;
      if (!book || (book.kind === 'pdf' && (!value.pdf || !value.pageCount)) || (book.kind === 'epub' && !value.epubReaderRef.current)) return null;
      const epub = value.epubReaderRef.current?.getSessionInfo();
      return { bookId: book.fingerprint, sessionId: book.id, title: book.metadata?.title ?? book.name, kind: book.kind, unitCount: book.kind === 'pdf' ? value.pageCount : epub?.count ?? 0, currentUnit: book.kind === 'pdf' ? value.currentPage - 1 : epub?.current ?? 0, strategy: book.kind === 'pdf' ? 'pdf-page-v1' : 'epub-cfi-900-v1' };
    }
    const adapter: ReaderAdapter = {
      session,
      async structure() {
        const captured = session(); if (!captured) return null;
        const units = captured.kind === 'pdf' ? Array.from({ length: captured.unitCount }, (_, index) => ({ index, label: String(index + 1), target: String(index) })) : await current.current.epubReaderRef.current?.getUnits() ?? [];
        if (session()?.sessionId !== captured.sessionId) throw new Error('阅读会话已切换');
        const result = session()!; workbench.reader.refresh(); return { session: result, units };
      },
      async navigate(target) {
        const value = current.current, now = session();
        if (!now || target.sessionId !== now.sessionId || target.unit >= now.unitCount) throw new Error('阅读位置不可用');
        if (now.kind === 'pdf') value.navigate(target.unit); else await value.epubReaderRef.current?.navigateUnit(target.unit);
      },
      observe() {
        const value = current.current, now = session(), surface = value.surfaceRef.current;
        const active = !!surface && !!now && value.ready && document.visibilityState === 'visible' && document.hasFocus() && !document.querySelector('[aria-modal="true"]');
        let regions: VisibleRegion[] = [];
        if (active && now?.kind === 'pdf') {
          for (const frame of surface!.querySelectorAll<HTMLElement>('[data-page-index][data-rendered="true"]')) {
            const pane = frame.closest<HTMLElement>('.main-pane, .pinned-pane') ?? surface!;
            const view = pane.getBoundingClientRect(), bounds = frame.getBoundingClientRect();
            const left = Math.max(0, bounds.left, view.left), right = Math.min(innerWidth, bounds.right, view.right);
            const top = Math.max(0, bounds.top, view.top), bottom = Math.min(innerHeight, bounds.bottom, view.bottom);
            if (right <= left || bottom <= top || !bounds.width || !bounds.height) continue;
            const unit = Number(frame.dataset.pageIndex), text = value.texts[unit];
            regions.push({ unit, viewId: pane.classList.contains('pinned-pane') ? 'pinned' : 'main', x: (left - bounds.left) / bounds.width, y: (top - bounds.top) / bounds.height, width: (right - left) / bounds.width, height: (bottom - top) / bounds.height, characters: text?.source !== 'empty' ? text?.text.length : undefined, basis: text?.source === 'ocr' ? 'ocr:' + text.ocr?.createdAt : text?.source ?? 'image' });
          }
        } else if (active) regions = value.epubReaderRef.current?.observeUnits() ?? [];
        return { session: now, timestamp: Date.now(), idleMs: Date.now() - lastActivity, active, regions };
      }
    };
    const unbind = workbench.reader.bind(adapter);
    return () => { unbind(); for (const event of events) window.removeEventListener(event, activity, true); };
  }, [workbench]);
  useEffect(() => workbench.reader.refresh(), [workbench, input.document?.id, input.currentPage, input.pageCount, input.epubLocation]);
}
