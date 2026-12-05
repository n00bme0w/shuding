import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import ePub, { type Book, type Rendition } from 'epubjs';
import type Contents from 'epubjs/types/contents';
import type { RenditionOptions } from 'epubjs/types/rendition';
import type { Location } from 'epubjs/types/rendition';
import type { EpubLocation } from '../../shared';
import { readingScrollBehavior } from './motion';
import { EpubStructure } from '../../features/reader/epub/structure';
import type { ReaderUnit, VisibleRegion } from '../../../packages/plugin-api';

type EpubReaderProps = {
  data: ArrayBuffer;
  scale: number;
  initialLocation?: EpubLocation;
  onLocationChange?: (location: EpubLocation) => void;
  onMetadata?: (metadata: { title?: string; author?: string; language?: string }) => void;
};

export type EpubReaderHandle = {
  next: () => Promise<void>;
  previous: () => Promise<void>;
  getUnits(): Promise<ReaderUnit[]>;
  getSessionInfo(): { count: number; current: number };
  navigateUnit(index: number): Promise<void>;
  navigateLocation(location: EpubLocation): Promise<void>;
  observeUnits(): VisibleRegion[];
};

function asProgression(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
}

const READER_THEME = `
  html { background: var(--canvas) !important; }
  body {
    box-sizing: border-box !important;
    max-width: var(--reader-max-width, 900px) !important;
    min-height: 100vh !important;
    margin: 0 auto !important;
    padding: 64px clamp(42px, 8vw, 104px) 112px !important;
    background: var(--paper) !important;
    color: var(--reader-ink) !important;
    font-family: var(--reader-font) !important;
    font-size: calc(var(--reader-size) * var(--reader-scale, 1)) !important;
    line-height: var(--reader-line-height) !important;
    box-shadow: 0 10px 30px color-mix(in srgb, var(--shadow-color) 16%, transparent) !important;
  }
  p { margin: 0 0 1.15em !important; text-indent: 2em; }
  h1, h2, h3, h4 { color: var(--reader-ink) !important; line-height: 1.4 !important; margin: 1.6em 0 .8em !important; }
  a { color: var(--accent) !important; }
  img, svg, video { max-width: 100% !important; height: auto !important; }
  pre, table { max-width: 100% !important; overflow-x: auto !important; }
  ::selection { background: color-mix(in srgb, var(--highlight) 48%, transparent) !important; }
  @media (max-width: 700px) {
    body { padding: 32px 24px 72px !important; }
  }
`;

export const EpubReader = forwardRef<EpubReaderHandle, EpubReaderProps>(function EpubReader({ data, scale, initialLocation, onLocationChange, onMetadata }, ref) {
  const hostRef = useRef<HTMLDivElement>(null);
  const renditionRef = useRef<Rendition | null>(null);
  const bookRef = useRef<Book | null>(null);
  const [structure] = useState(() => new EpubStructure(() => bookRef.current, () => renditionRef.current, () => hostRef.current));
  const [error, setError] = useState<string | null>(null);
  const callbacks = useRef({ onLocationChange, onMetadata });
  callbacks.current = { onLocationChange, onMetadata };
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  useImperativeHandle(ref, () => ({
    getUnits: () => structure.build(),
    getSessionInfo: () => structure.info(),
    navigateUnit: index => structure.navigate(index),
    navigateLocation: async location => { await renditionRef.current?.display(location.cfi || location.href); },
    observeUnits: () => structure.observe(),
    next: async () => {
      const container = hostRef.current?.querySelector<HTMLElement>('.epub-container');
      if (!container) return;
      container.scrollBy({ top: Math.max(container.clientHeight * 0.85, 1), behavior: readingScrollBehavior() });
    },
    previous: async () => {
      const container = hostRef.current?.querySelector<HTMLElement>('.epub-container');
      if (!container) return;
      container.scrollBy({ top: -Math.max(container.clientHeight * 0.85, 1), behavior: readingScrollBehavior() });
    }
  }), []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let ready = false;
    host.replaceChildren();
    structure.reset();
    setError(null);
    const normalizedData = data.slice(0);
    const book = ePub(normalizedData);
    book.on('openFailed', (cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : JSON.stringify(cause));
    });
    const renditionOptions = {
      manager: 'continuous',
      flow: 'scrolled',
      width: host.clientWidth,
      height: host.clientHeight,
      overflow: 'auto',
      fullsize: false,
      allowScriptedContent: false,
      spread: 'none',
    } as unknown as RenditionOptions;
    const rendition = book.renderTo(host, renditionOptions);
    bookRef.current = book;
    renditionRef.current = rendition;
    let readerMetrics = '';
    let readerCss = '';
    const activityDocs = new WeakSet<Document>();
    const reportActivity = () => window.dispatchEvent(new Event('shuding:reader-activity'));
    const styleContents = (contents: Contents) => {
      void contents.addStylesheetCss(readerCss, 'shuding-reader');
      if (!activityDocs.has(contents.document)) {
        activityDocs.add(contents.document);
        for (const event of ['wheel', 'pointerdown', 'pointermove', 'touchstart', 'keydown']) contents.document.addEventListener(event, reportActivity, { passive: true });
      }
    };
    rendition.hooks.content.register(styleContents);
    const applyReaderTheme = () => {
      const style = getComputedStyle(document.documentElement);
      const keys = ['--canvas', '--paper', '--reader-ink', '--reader-font', '--reader-size', '--reader-line-height', '--reader-max-width', '--accent', '--highlight', '--shadow-color'];
      const declarations = keys.map(key => [key, style.getPropertyValue(key).trim()]).filter(([, value]) => value);
      const metrics = declarations.filter(([key]) => key.startsWith('--reader-') && key !== '--reader-ink').map(pair => pair.join(':')).join(';');
      const location = ready && metrics !== readerMetrics ? rendition.currentLocation() as unknown as Location : null;
      readerMetrics = metrics;
      const customStyles = document.getElementById('shuding-theme-css') as HTMLStyleElement | null;
      const fonts = Array.from(customStyles?.sheet?.cssRules ?? []).filter(rule => rule.type === CSSRule.FONT_FACE_RULE).map(rule => rule.cssText).join('\n');
      readerCss = fonts + ':root{' + declarations.map(([key, value]) => key + ':' + value + ';').join('') + '}' + READER_THEME;
      // epub.js 0.3's theme injection omits serialized CSS for newly created views.
      // The content hook covers future iframes; update existing ones directly.
      for (const contents of rendition.getContents() as unknown as Contents[]) styleContents(contents);
      rendition.themes.override('--reader-scale', String(scaleRef.current), true);
      if (location?.start?.cfi) {
        window.requestAnimationFrame(() => { if (!cancelled) void rendition.display(location.start.cfi).catch(() => {}); });
      }
    };
    window.addEventListener('shuding:appearance', applyReaderTheme);
    const reportLocation = (location: Location) => {
      const start = location.start;
      if (!start || cancelled || !ready) return;
      const progression = asProgression(((start.displayed?.page ?? 1) - 1) / Math.max(1, start.displayed?.total ?? 1));
      callbacks.current.onLocationChange?.({ kind: 'epub', spineIndex: start.index ?? 0, href: start.href ?? '', cfi: start.cfi, progression });
    };
    rendition.on('relocated', reportLocation);
    // Keyboard events inside EPUB iframes do not bubble to the app window.
    // Forward only reading-mode controls, leaving book content keys alone.
    const forwardReadingKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editable = target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');
      if (event.defaultPrevented || editable || (event.key !== 'Escape' && !(event.key === 'Enter' && event.shiftKey && (event.ctrlKey || event.metaKey)))) return;
      // epub.js forwards these from a passive document listener.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, bubbles: true, cancelable: true }));
    };
    rendition.on('keydown', forwardReadingKey);
    let resizeFrame = 0;
    let lastWidth = host.clientWidth;
    let lastHeight = host.clientHeight;
    const observer = new ResizeObserver(() => {
      if (cancelled || (host.clientWidth === lastWidth && host.clientHeight === lastHeight)) return;
      lastWidth = host.clientWidth;
      lastHeight = host.clientHeight;
      window.cancelAnimationFrame(resizeFrame);
      resizeFrame = window.requestAnimationFrame(() => {
        // Let the app's grid and the iframe's own ResizeObservers finish their
        // layout pass before asking epub.js to repaginate and restore the CFI.
        resizeFrame = window.requestAnimationFrame(() => {
          void rendition.started.then(() => {
            if (!cancelled && lastWidth > 0 && lastHeight > 0) rendition.resize(lastWidth, lastHeight);
          });
        });
      });
    });
    observer.observe(host);
    void book.ready.then(async () => {
      if (cancelled) return;
      const metadata = await book.loaded.metadata;
      if (!cancelled) callbacks.current.onMetadata?.({ title: metadata.title, author: metadata.creator, language: metadata.language });
      applyReaderTheme();
      await rendition.display(initialLocation?.cfi || initialLocation?.href || undefined);
      if (cancelled) return;
      ready = true;
      await rendition.reportLocation();
    }).catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : 'EPUB 无法解析'); });
    return () => {
      cancelled = true;
      structure.reset();
      observer.disconnect();
      window.cancelAnimationFrame(resizeFrame);
      rendition.off('relocated', reportLocation);
      rendition.off('keydown', forwardReadingKey);
      window.removeEventListener('shuding:appearance', applyReaderTheme);
      rendition.destroy();
      book.destroy();
      renditionRef.current = null;
      bookRef.current = null;
      host.replaceChildren();
    };
  }, [data]);

  useEffect(() => {
    const rendition = renditionRef.current;
    if (rendition) rendition.themes.override('--reader-scale', String(scale), true);
  }, [scale]);

  return <div className="epub-reader" ref={hostRef} aria-label="EPUB 阅读区">{error ? <div className="page-placeholder" role="alert"><strong>EPUB 打开失败</strong><span>{error}</span></div> : null}</div>;
});
