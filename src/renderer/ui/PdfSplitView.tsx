import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Anchor, Note } from '../../shared';
import { readingScrollBehavior } from './motion';

type PageDimensions = {
  width: number;
  height: number;
};

type NormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const ignoreViewportChange = () => {};

type PdfSplitViewProps = {
  pdf: PDFDocumentProxy;
  scale: number;
  outputScale: number;
  pageDimensions: Map<number, PageDimensions>;
  pageRenderPriorities: Map<number, number>;
  pinnedPageIndex: number | null;
  onMainPageChange: (pageIndex: number) => void;
  onPinnedPageChange: (pageIndex: number | null) => void;
  renderPage: (props: {
    pdf: PDFDocumentProxy;
    pageIndex: number;
    scale: number;
    outputScale: number;
    dimensions: PageDimensions | undefined;
    renderPriority: number | undefined;
    scrollRootRef: React.RefObject<HTMLElement | null>;
    anchors: Anchor[];
    notesByAnchorId: Record<string, Note[]>;
    activeAnchorId: string | null;
    hoveredAnchorId: string | null;
    draftRects: NormalizedRect[];
    onViewportChange: (pageIndex: number, isVisible: boolean) => void;
  }) => React.ReactNode;
  anchors: Anchor[];
  notesByAnchorId: Record<string, Note[]>;
  activeAnchorId: string | null;
  hoveredAnchorId: string | null;
  draftRects: NormalizedRect[];
  onViewportChange: (pageIndex: number, isVisible: boolean) => void;
};

export type PdfSplitViewHandle = {
  scrollToPage: (pageIndex: number, pane: 'main' | 'pinned') => void;
};

export const PdfSplitView = forwardRef<PdfSplitViewHandle, PdfSplitViewProps>(
  function PdfSplitView(
    {
      pdf,
      scale,
      outputScale,
      pageDimensions,
      pageRenderPriorities,
      pinnedPageIndex,
      onMainPageChange,
      onPinnedPageChange,
      renderPage,
      anchors,
      notesByAnchorId,
      activeAnchorId,
      hoveredAnchorId,
      draftRects,
      onViewportChange
    },
    ref
  ) {
    const mainScrollRef = useRef<HTMLDivElement>(null);
    const pinnedScrollRef = useRef<HTMLDivElement>(null);

    useImperativeHandle(ref, () => ({
      scrollToPage: (pageIndex: number, pane: 'main' | 'pinned') => {
        const scrollRoot = pane === 'main' ? mainScrollRef.current : pinnedScrollRef.current;
        if (!scrollRoot) return;
        const frame = scrollRoot.querySelector<HTMLElement>(`[data-page-index="${pageIndex}"]`);
        if (frame) {
          scrollRoot.scrollTo({ top: Math.max(frame.offsetTop - 24, 0), behavior: readingScrollBehavior() });
        }
      }
    }), []);

    const isSplitMode = pinnedPageIndex !== null;

    useEffect(() => {
      const scrollRoot = mainScrollRef.current;
      if (!scrollRoot) return;

      let frame = 0;
      const updateCurrentPage = () => {
        frame = 0;
        const rootTop = scrollRoot.getBoundingClientRect().top;
        const pages = Array.from(scrollRoot.querySelectorAll<HTMLElement>('[data-page-index]'));
        let currentPageIndex = 0;
        for (const page of pages) {
          if (page.getBoundingClientRect().top <= rootTop + 32) {
            currentPageIndex = Number(page.dataset.pageIndex) || 0;
          } else {
            break;
          }
        }
        onMainPageChange(currentPageIndex);
      };
      const onScroll = () => {
        if (!frame) frame = window.requestAnimationFrame(updateCurrentPage);
      };

      updateCurrentPage();
      scrollRoot.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        scrollRoot.removeEventListener('scroll', onScroll);
        if (frame) window.cancelAnimationFrame(frame);
      };
    }, [onMainPageChange]);

    return (
      <div className={`pdf-split-container${isSplitMode ? ' split-active' : ''}`} aria-label="PDF 分屏阅读">
        <div className="pdf-pane main-pane" ref={mainScrollRef}>
          <div className="page-flow">
            {Array.from({ length: pdf.numPages }, (_, pageIndex) =>
              renderPage({
                pdf,
                pageIndex,
                scale,
                outputScale,
                dimensions: pageDimensions.get(pageIndex),
                renderPriority: pageRenderPriorities.get(pageIndex),
                scrollRootRef: mainScrollRef,
                anchors: anchors.filter((anchor) => anchor.pageIndex === pageIndex),
                notesByAnchorId,
                activeAnchorId,
                hoveredAnchorId,
                draftRects: draftRects,
                onViewportChange
              })
            )}
          </div>
        </div>

        {isSplitMode && pinnedPageIndex !== null && (
          <div
            className="pdf-pane pinned-pane"
            ref={pinnedScrollRef}
          >
            <div className="pdf-pane-header pinned">
              <span>参考页 · 第 {pinnedPageIndex + 1} 页</span>
              <div className="pinned-controls">
                <button
                  type="button"
                  aria-label="参考页上一页"
                  onClick={() => onPinnedPageChange(Math.max(0, pinnedPageIndex - 1))}
                  disabled={pinnedPageIndex <= 0}
                  title="上一页"
                >
                  ‹
                </button>
                <button
                  type="button"
                  aria-label="参考页下一页"
                  onClick={() => onPinnedPageChange(Math.min(pdf.numPages - 1, pinnedPageIndex + 1))}
                  disabled={pinnedPageIndex >= pdf.numPages - 1}
                  title="下一页"
                >
                  ›
                </button>
                <button
                  type="button"
                  className="pin-close"
                  aria-label="退出分屏"
                  onClick={() => onPinnedPageChange(null)}
                  title="退出分屏"
                >
                  ×
                </button>
              </div>
            </div>
            <div className="page-flow pinned-flow">
              {renderPage({
                pdf,
                pageIndex: pinnedPageIndex,
                scale,
                outputScale,
                dimensions: pageDimensions.get(pinnedPageIndex),
                renderPriority: 0,
                scrollRootRef: pinnedScrollRef,
                anchors: anchors.filter((anchor) => anchor.pageIndex === pinnedPageIndex),
                notesByAnchorId,
                activeAnchorId,
                hoveredAnchorId,
                draftRects: [],
                onViewportChange: ignoreViewportChange
              })}
            </div>
          </div>
        )}
      </div>
    );
  }
);
