import { ExtensionSlot } from '../../../extensions/renderer/ExtensionHost';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import { renderOcrTextLayer } from '../../../renderer/ui/ocrTextLayer';
import type { Anchor, Note, OcrPage } from '../../../shared';
type NormalizedRect = { x: number; y: number; width: number; height: number };
const MAX_OUTPUT_SCALE = 2;
const FALLBACK_PAGE_DIMENSIONS = { width: 612, height: 792 };
export type PageDimensions = {
  width: number;
  height: number;
};

type PdfPageProps = {
  pdf: PDFDocumentProxy;
  ocrPage?: OcrPage;
  pageIndex: number;
  scale: number;
  outputScale: number;
  dimensions: PageDimensions | undefined;
  renderPriority: number | undefined;
  scrollRootRef: RefObject<HTMLElement | null>;
  anchors: Anchor[];
  notesByAnchorId: Record<string, Note[]>;
  activeAnchorId: string | null;
  hoveredAnchorId: string | null;
  draftRects: NormalizedRect[];
  onViewportChange: (pageIndex: number, isVisible: boolean) => void;
};

function getOutputScale() {
  return Math.min(window.devicePixelRatio || 1, MAX_OUTPUT_SCALE);
}

export function useOutputScale() {
  const [outputScale, setOutputScale] = useState(getOutputScale);

  useEffect(() => {
    let resolutionQuery: MediaQueryList | null = null;

    const updateOutputScale = () => {
      const devicePixelRatio = window.devicePixelRatio || 1;
      const nextOutputScale = Math.min(devicePixelRatio, MAX_OUTPUT_SCALE);
      setOutputScale((currentOutputScale) => (
        currentOutputScale === nextOutputScale ? currentOutputScale : nextOutputScale
      ));

      resolutionQuery?.removeEventListener('change', updateOutputScale);
      resolutionQuery = window.matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      resolutionQuery.addEventListener('change', updateOutputScale);
    };

    updateOutputScale();
    window.addEventListener('resize', updateOutputScale);

    return () => {
      window.removeEventListener('resize', updateOutputScale);
      resolutionQuery?.removeEventListener('change', updateOutputScale);
    };
  }, []);

  return outputScale;
}

export function PdfPage({
  pdf,
  ocrPage,
  pageIndex,
  scale,
  outputScale,
  dimensions,
  renderPriority,
  scrollRootRef,
  anchors,
  notesByAnchorId,
  activeAnchorId,
  hoveredAnchorId,
  draftRects,
  onViewportChange
}: PdfPageProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const pageDimensions = dimensions ?? FALLBACK_PAGE_DIMENSIONS;
  const shouldRender = renderPriority !== undefined;

  useEffect(() => {
    const frame = frameRef.current;
    const scrollRoot = scrollRootRef.current;
    if (!frame || !scrollRoot) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const latestEntry = entries.at(-1);
        if (latestEntry) onViewportChange(pageIndex, latestEntry.isIntersecting);
      },
      { root: scrollRoot, threshold: [0, 0.5] }
    );

    observer.observe(frame);
    return () => {
      observer.disconnect();
      onViewportChange(pageIndex, false);
    };
  }, [onViewportChange, pageIndex, scrollRootRef]);

  useEffect(() => {
    if (!shouldRender) {
      return;
    }

    const canvas = canvasRef.current;
    const textLayer = textLayerRef.current;
    if (!canvas || !textLayer) {
      return;
    }

    let cancelled = false;
    let renderTask: ReturnType<PDFPageProxy['render']> | null = null;
    let textLayerTask: TextLayer | null = null;
    let page: PDFPageProxy | null = null;
    let startTimer: number | null = null;

    const renderPage = async () => {
      try {
        page = await pdf.getPage(pageIndex + 1);
        if (cancelled) {
          return;
        }

        const viewport = page.getViewport({ scale });
        const context = canvas.getContext('2d');
        if (!context) {
          return;
        }

        frameRef.current?.style.setProperty('width', `${viewport.width}px`);
        frameRef.current?.style.setProperty('min-height', `${viewport.height}px`);
        frameRef.current?.style.setProperty('--scale-factor', `${scale}`);
        canvas.width = Math.ceil(viewport.width * outputScale);
        canvas.height = Math.ceil(viewport.height * outputScale);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        textLayer.replaceChildren();
        textLayer.style.width = `${viewport.width}px`;
        textLayer.style.height = `${viewport.height}px`;

        renderTask = page.render({
          canvasContext: context,
          viewport,
          transform: [outputScale, 0, 0, outputScale, 0, 0]
        });
        if (ocrPage) {
          renderOcrTextLayer(textLayer, ocrPage, viewport.width, viewport.height);
        } else {
          delete textLayer.dataset.ocr;
          delete textLayer.dataset.confidence;
          textLayerTask = new TextLayer({ textContentSource: page.streamTextContent(), container: textLayer, viewport });
          void textLayerTask.render().catch((error: unknown) => {
            if (!cancelled) console.error(`Unable to render PDF text layer for page ${pageIndex + 1}.`, error);
          });
        }
        await renderTask.promise;
        if (!cancelled && frameRef.current) frameRef.current.dataset.rendered = 'true';
      } catch (error) {
        if (!cancelled) {
          console.error(`Unable to render PDF page ${pageIndex + 1}.`, error);
        }
      }
    };

    if (renderPriority === 0) {
      void renderPage();
    } else {
      startTimer = window.setTimeout(() => {
        startTimer = null;
        void renderPage();
      }, Math.min(renderPriority * 75, 500));
    }

    return () => {
      cancelled = true;
      if (startTimer !== null) {
        window.clearTimeout(startTimer);
      }
      renderTask?.cancel();
      if (frameRef.current) delete frameRef.current.dataset.rendered;
      textLayerTask?.cancel();
      page?.cleanup();
      canvas.width = 0;
      canvas.height = 0;
      canvas.style.width = '';
      canvas.style.height = '';
      textLayer.replaceChildren();
    };
  // Priority only schedules the first render; reordering nearby pages must not clear their canvases.
  }, [outputScale, pageIndex, pdf, shouldRender, scale, ocrPage]);

  return (
    <div
      className="page-frame"
      data-page-index={pageIndex}
      ref={frameRef}
      style={{
        width: `${pageDimensions.width * scale}px`,
        minHeight: `${pageDimensions.height * scale}px`
      }}
    >
      {shouldRender ? (
        <>
          <ExtensionSlot slot="reader.page.corner" unit={pageIndex} />
      <canvas className="page-canvas" ref={canvasRef} />
          <div className="text-layer" ref={textLayerRef} />
        </>
      ) : null}
      <div className="anchor-overlay">
        {draftRects.map((rect, index) => (
          <div
            className="draft-highlight"
            key={`draft-${index}`}
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`
            }}
          />
        ))}
        {anchors.flatMap((anchor) => {
          const rects = anchor.normalizedRects?.length ? anchor.normalizedRects : [anchor.normalizedRect];
          return rects.map((rect, index) => (
            <div
              className={`anchor-highlight${anchor.id === activeAnchorId ? ' active' : ''}`}
              key={`${anchor.id}-${index}`}
              data-anchor-id={anchor.id}
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.width * 100}%`,
                height: `${rect.height * 100}%`
              }}
            />
          ));
        })}
        {anchors.flatMap((anchor) => {
          const notes = notesByAnchorId[anchor.id] ?? [];
          if (notes.length === 0 || (anchor.id !== activeAnchorId && anchor.id !== hoveredAnchorId)) {
            return [];
          }
          const latestNote = notes.at(-1);
          if (!latestNote) return [];
          return [
            <div
              className="reading-note-preview"
              key={`note-preview-${anchor.id}`}
              style={{
                left: `${Math.min(anchor.normalizedRect.x + anchor.normalizedRect.width + 0.015, 0.68) * 100}%`,
                top: `${Math.min(anchor.normalizedRect.y, 0.82) * 100}%`
              }}
            >
              <div className="reading-note-preview-header">
                <span>笔记</span>
                <span>{notes.length} 条</span>
              </div>
              <p>{latestNote.body}</p>
            </div>
          ];
        })}
      </div>
    </div>
  );
}
