import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import { MarkdownContent } from '../../features/conversations/MarkdownContent';
import { ToolActivityDisclosure, type ToolActivity } from '../../features/conversations/ToolActivityDisclosure';
import { PdfPage, useOutputScale, type PageDimensions } from '../../features/reader/pdf/PdfPage';
import { useWorkbench, useWorkbenchState } from '../../workbench/react';
import { useWorkspaceCommands } from '../../workbench/shell/useWorkspaceCommands';
import { ExtensionPanel, ExtensionSettings, ExtensionSlot } from '../../extensions/renderer/ExtensionHost';
import { useReaderBridge } from '../../features/reader/useReaderBridge';
import { BookKnowledgeStatus } from '../knowledge/BookKnowledgeStatus';
import { ReadingIndexPanel, ReadingNavigationNotice } from '../reading-index/ReadingIndexPanel';
import { useReadingIndexes } from '../reading-index/useReadingIndexes';
import { useIndexNavigation } from '../reading-index/useIndexNavigation';
import type { ReadingNavigationResult } from '../../shared/reading-index';
import { resolveQuoteHighlight } from '../../renderer/ui/quoteGeometry';
import { extractSelectionContext, selectionReadingContext } from '../../renderer/ui/readingContext';
import { EpubReader, type EpubReaderHandle } from '../../renderer/ui/EpubReader';
import { FloatingScreenshot } from '../../renderer/ui/FloatingScreenshot';
import { PdfSplitView, type PdfSplitViewHandle } from '../../renderer/ui/PdfSplitView';
import { EmptyState, LibrarySidebar, ToolbarButton } from '../../renderer/ui/AppChrome';
import { Icon } from '../../renderer/ui/Icon';
import { AppearancePanel } from '../../renderer/appearance/AppearancePanel';
import { flushAppearance } from '../../renderer/appearance/store';
import { usePdfText } from '../../renderer/ui/usePdfText';
import { useReaderFocus } from '../../renderer/ui/useReaderFocus';
import { useReadingPosition } from '../../renderer/ui/useReadingPosition';
import { AnimatePresence, motion } from 'motion/react';
import { readingScrollBehavior, useReadingMotion } from '../../renderer/ui/motion';
import { normalizeQuote } from '../../shared';
import type {
  AgentTask,
  AiSettings,
  Anchor,
  AnchorDraft,
  ConversationAnchor,
  ConversationEvent,
  ConversationMessage,
  ConversationReadingContext,
  ConversationReadingPosition,
  ConversationSessionSummary,
  ConversationSnapshot,
  Note,
  OpenedDocument,
  OcrPage,
  EpubLocation,
  PendingNoteProposal,
  RecentDocument
} from '../../shared';

GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();

type PageRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type NormalizedRect = PageRect;

type PdfSelection = {
  kind?: 'text' | 'ocr';
  quote: string;
  pageIndex: number;
  pageRect: PageRect;
  normalizedRect: NormalizedRect;
  normalizedRects: NormalizedRect[];
};

type DraftSelection = PdfSelection & {
  documentId: string;
  surroundingText?: string;
  selectedSentence?: string;
};

type DrawerMode = string | null;

type ScreenshotSelection = {
  pageIndex: number;
  pane: 'single' | 'main' | 'pinned';
  startX: number;
  startY: number;
  endX: number;
  endY: number;
};

type SelectionActionPosition = {
  left: number;
  top: number;
};

type AnchorContextMenu = SelectionActionPosition & {
  anchorId: string;
};

type BookIndexConsent = {
  conversationId: string;
  documentFingerprint: string;
  estimatedDiskBytes: number;
};

type BookIndexProgress = {
  current: number;
  total: number;
  phase: 'extracting' | 'saving';
};

type ConfirmationRequest = {
  title: string;
  message: string;
  confirmLabel?: string;
};

function findTextLayerTarget(pageFrame: HTMLElement, quote: string) {
  const spans = Array.from(pageFrame.querySelectorAll<HTMLElement>('.text-layer span'));
  const normalizedQuote = normalizeQuote(quote);
  if (!normalizedQuote || spans.length === 0) return null;
  const tokens = normalizedQuote.split(/\s+/).filter((token) => token.length >= 8).sort((a, b) => b.length - a.length);
  const candidates = tokens.length > 0 ? tokens : [normalizedQuote.slice(0, 24)];
  return spans.find((span) => {
    const text = normalizeQuote(span.textContent ?? '');
    return candidates.some((candidate) => text.includes(candidate));
  }) ?? null;
}

type SelectionGeometry = {
  pageIndex: number;
  pageBounds: DOMRect;
  selectedRect: DOMRect;
  clientRects: DOMRect[];
};

const DEFAULT_SCALE = 1.5;
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const PAGE_WINDOW_RADIUS = 3;
const MAX_OUTPUT_SCALE = 2;
const FALLBACK_PAGE_DIMENSIONS = { width: 612, height: 792 };
const MIN_SELECTION_RECT_SIZE = 0.5;
const SELECTION_LINE_TOLERANCE = 3;
const SELECTION_MERGE_GAP = 6;
const SELECTION_HORIZONTAL_PADDING = 1.5;
const SELECTION_VERTICAL_PADDING = 1;

const DRAWER_MIN = 300;
const DRAWER_DEFAULT = 380;
const DRAWER_MAX = 560;

type AiView = 'chat' | 'list';

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function nextZoom(current: number, direction: -1 | 1) {
  const floor = Math.round(current * 100);
  let step = 5;
  if (floor >= 100 && floor <= 200) step = 10;
  if (floor > 200) step = 25;
  const next = floor + direction * step;
  return clamp(next / 100, MIN_SCALE, MAX_SCALE);
}

function getSelectionGeometry(selection: Selection): SelectionGeometry | null {
  if (selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? range.startContainer as Element
    : range.startContainer.parentElement;
  const pageWrapper = startElement?.closest<HTMLElement>('[data-page-index]');
  if (!pageWrapper) {
    return null;
  }

  const pageBounds = pageWrapper.getBoundingClientRect();
  const selectedRect = range.getBoundingClientRect();
  const clientRects = Array.from(range.getClientRects());
  if (pageBounds.width <= 0 || pageBounds.height <= 0 || clientRects.length === 0) {
    return null;
  }

  const pageIndex = Number(pageWrapper.dataset.pageIndex);
  return Number.isInteger(pageIndex) ? { pageIndex, pageBounds, selectedRect, clientRects } : null;
}

function normalizeSelectionRects({ pageBounds, clientRects }: SelectionGeometry): NormalizedRect[] {
  const clippedRects = clientRects.flatMap((clientRect) => {
    const left = clamp(clientRect.left, pageBounds.left, pageBounds.right);
    const top = clamp(clientRect.top, pageBounds.top, pageBounds.bottom);
    const right = clamp(clientRect.right, pageBounds.left, pageBounds.right);
    const bottom = clamp(clientRect.bottom, pageBounds.top, pageBounds.bottom);
    const width = right - left;
    const height = bottom - top;
    if (width < MIN_SELECTION_RECT_SIZE || height < MIN_SELECTION_RECT_SIZE) {
      return [];
    }

    return [{ left, top, right, bottom }];
  });

  const lines: Array<{ top: number; bottom: number; rects: typeof clippedRects }> = [];
  for (const rect of clippedRects.sort((left, right) => left.top - right.top || left.left - right.left)) {
    const line = lines.find((candidate) => (
      Math.abs(candidate.top - rect.top) <= SELECTION_LINE_TOLERANCE &&
      Math.abs(candidate.bottom - rect.bottom) <= SELECTION_LINE_TOLERANCE
    ));
    if (line) {
      line.rects.push(rect);
      line.top = Math.min(line.top, rect.top);
      line.bottom = Math.max(line.bottom, rect.bottom);
    } else {
      lines.push({ top: rect.top, bottom: rect.bottom, rects: [rect] });
    }
  }

  return lines.flatMap((line) => {
    const bands: Array<{ left: number; top: number; right: number; bottom: number }> = [];
    for (const rect of line.rects.sort((left, right) => left.left - right.left)) {
      const previous = bands.at(-1);
      if (previous && rect.left - previous.right <= SELECTION_MERGE_GAP) {
        previous.right = Math.max(previous.right, rect.right);
        previous.top = Math.min(previous.top, rect.top);
        previous.bottom = Math.max(previous.bottom, rect.bottom);
      } else {
        bands.push({ ...rect });
      }
    }

    return bands.map((band) => {
      const left = clamp(band.left - SELECTION_HORIZONTAL_PADDING, pageBounds.left, pageBounds.right);
      const top = clamp(band.top - SELECTION_VERTICAL_PADDING, pageBounds.top, pageBounds.bottom);
      const right = clamp(band.right + SELECTION_HORIZONTAL_PADDING, pageBounds.left, pageBounds.right);
      const bottom = clamp(band.bottom + SELECTION_VERTICAL_PADDING, pageBounds.top, pageBounds.bottom);
      return {
        x: (left - pageBounds.left) / pageBounds.width,
        y: (top - pageBounds.top) / pageBounds.height,
        width: (right - left) / pageBounds.width,
        height: (bottom - top) / pageBounds.height
      };
    });
  });
}

function hasSameSelectionPreview(
  current: { pageIndex: number; rects: NormalizedRect[] } | null,
  nextPageIndex: number,
  nextRects: NormalizedRect[]
) {
  return current?.pageIndex === nextPageIndex &&
    current.rects.length === nextRects.length &&
    current.rects.every((rect, index) => {
      const nextRect = nextRects[index];
      return rect.x === nextRect.x &&
        rect.y === nextRect.y &&
        rect.width === nextRect.width &&
        rect.height === nextRect.height;
    });
}

  function formatRecentOpenedAt(openedAt: string) {
  const date = new Date(openedAt);
  if (Number.isNaN(date.getTime())) {
    return '打开时间未知';
  }

  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date);
}

function formatSessionTime(lastUsedAt: string) {
  const date = new Date(lastUsedAt);
  return Number.isNaN(date.getTime()) ? '时间未知' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

export function ReaderWorkspace() {
  const workbench = useWorkbench();
  const workbenchState = useWorkbenchState();
  useEffect(() => {
    const entries = [workbench.registerPanel({ id: 'reading-index', title: '阅读索引', owner: '书钉' }), workbench.registerPanel({ id: 'annotations', title: '标注', owner: '书钉' }), workbench.registerPanel({ id: 'note', title: '笔记', owner: '书钉' }), workbench.registerPanel({ id: 'ai', title: 'AI 对话', owner: '书钉' }), workbench.registerSettings({ id: 'appearance', title: '外观', owner: '书钉' }), workbench.registerSettings({ id: 'ai', title: 'AI 服务', owner: '书钉' }), workbench.registerSettings({ id: 'extensions', title: '插件', owner: '书钉' })];
    return () => entries.reverse().forEach(entry => entry.dispose());
  }, [workbench]);
  const readingMotion = useReadingMotion();
  const bridgeAvailable = typeof window.shuding !== 'undefined';
  const [selectionText, setSelectionText] = useState('选中一句话后在这里生成锚点');
  const [openedDocument, setOpenedDocument] = useState<OpenedDocument | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageDimensions, setPageDimensions] = useState<Map<number, PageDimensions>>(() => new Map());
  const [visiblePageIndices, setVisiblePageIndices] = useState<Set<number>>(() => new Set());
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [epubLocation, setEpubLocation] = useState<EpubLocation | null>(null);
  const [positionReady, setPositionReady] = useState<string | null>(null);
  const [scale, setScale] = useState(DEFAULT_SCALE);
  const [anchors, setAnchors] = useState<Anchor[]>([]);
  const [notesByAnchorId, setNotesByAnchorId] = useState<Record<string, Note[]>>({});
  const [activeAnchor, setActiveAnchor] = useState<Anchor | null>(null);
  const [hoveredAnchorId, setHoveredAnchorId] = useState<string | null>(null);
  const [draftSelection, setDraftSelection] = useState<DraftSelection | null>(null);
  const [selectionPreview, setSelectionPreview] = useState<{ pageIndex: number; rects: NormalizedRect[] } | null>(null);
  const [noteBody, setNoteBody] = useState('');
  const [noteEditorOpen, setNoteEditorOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [noteSaveError, setNoteSaveError] = useState<string | null>(null);
  const [noteSaved, setNoteSaved] = useState(false);
  const [loadingDocument, setLoadingDocument] = useState(false);
  const [recentDocuments, setRecentDocuments] = useState<RecentDocument[]>([]);
  const [recentDocumentsError, setRecentDocumentsError] = useState<string | null>(null);
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null);
  const [aiBaseUrl, setAiBaseUrl] = useState('');
  const [aiModelId, setAiModelId] = useState('');
  const [aiApiKey, setAiApiKey] = useState('');
  const [savingAiSettings, setSavingAiSettings] = useState(false);
  const [aiSettingsError, setAiSettingsError] = useState<string | null>(null);
  const [conversation, setConversation] = useState<ConversationSnapshot | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversationSessions, setConversationSessions] = useState<ConversationSessionSummary[]>([]);
  const [conversationDraft, setConversationDraft] = useState('');
  const [conversationImages, setConversationImages] = useState<Array<{ data: string; mimeType: string; url: string; name: string }>>([]);
  const [conversationRunning, setConversationRunning] = useState(false);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [speechRecognitionState, setSpeechRecognitionState] = useState<'idle' | 'listening' | 'transcribing'>('idle');
  const [speechRecognitionError, setSpeechRecognitionError] = useState<string | null>(null);
  const [assistantDraft, setAssistantDraft] = useState('');
  const [toolActivities, setToolActivities] = useState<ToolActivity[]>([]);
  const [agentTaskApproval, setAgentTaskApproval] = useState<AgentTask | null>(null);
  const [resolvingAgentTask, setResolvingAgentTask] = useState(false);
  const [conversationError, setConversationError] = useState<string | null>(null);
  const [pendingProposal, setPendingProposal] = useState<PendingNoteProposal | null>(null);
  const [savingProposal, setSavingProposal] = useState(false);
  const [conversationNoteStatus, setConversationNoteStatus] = useState<string | null>(null);
  const [ephemeralSummary, setEphemeralSummary] = useState('');
  const drawerMode = workbenchState.panelId;
  function setDrawerMode(value: DrawerMode | ((current: DrawerMode) => DrawerMode)) {
    const next = typeof value === 'function' ? value(workbench.state.getSnapshot().panelId) : value;
    if (next) workbench.openPanel(next); else workbench.hidePanel();
  }
  const [compactWindow, setCompactWindow] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  const [drawerWidth, setDrawerWidth] = useState(DRAWER_DEFAULT);
  const [isResizingDrawer, setIsResizingDrawer] = useState(false);
  const [aiView, setAiView] = useState<AiView>('chat');
  const settingsOpen = !!workbenchState.settingsPage;
  const settingsTab = workbenchState.settingsPage ?? 'appearance';
  function setSettingsOpen(open: boolean) { if (open) { if (!workbench.state.getSnapshot().settingsPage) workbench.openSettings(); } else workbench.closeSettings(); }
  function setSettingsTab(page: string) { workbench.openSettings(page); }
  const [aiSettingsSaved, setAiSettingsSaved] = useState(false);
  const [selectionActionPosition, setSelectionActionPosition] = useState<SelectionActionPosition | null>(null);
  const [selectionActionError, setSelectionActionError] = useState<string | null>(null);
  const [anchorContextMenu, setAnchorContextMenu] = useState<AnchorContextMenu | null>(null);
  const [bookIndexConsent, setBookIndexConsent] = useState<BookIndexConsent | null>(null);
  const [bookIndexStatus, setBookIndexStatus] = useState<'building' | 'ready' | 'declined' | 'missing'>('missing');
  const [buildingBookIndex, setBuildingBookIndex] = useState(false);
  const [bookIndexProgress, setBookIndexProgress] = useState<BookIndexProgress | null>(null);
  const [navigationNotice, setNavigationNotice] = useState<{ page: number; reason?: string } | null>(null);
  const [readingNavigation, setReadingNavigation] = useState<ReadingNavigationResult | null>(null);
  const [confirmationRequest, setConfirmationRequest] = useState<ConfirmationRequest | null>(null);
  const [pinnedPageIndex, setPinnedPageIndex] = useState<number | null>(null);
  const [floatingScreenshots, setFloatingScreenshots] = useState<Array<{ id: string; imageDataUrl: string; position: { x: number; y: number }; zIndex: number }>>([]);
  const [screenshotSelectionMode, setScreenshotSelectionMode] = useState(false);
  const [screenshotSelection, setScreenshotSelection] = useState<ScreenshotSelection | null>(null);
  const outputScale = useOutputScale();
  const pageSurfaceRef = useRef<HTMLElement>(null);
  const epubReaderRef = useRef<EpubReaderHandle>(null);
  const pdfSplitViewRef = useRef<PdfSplitViewHandle>(null);
  const screenshotSelectionRef = useRef<ScreenshotSelection | null>(null);
  const screenshotZIndexRef = useRef(1000);
  const screenshotPositionIndexRef = useRef(0);
  const openedDocumentRef = useRef<OpenedDocument | null>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const settingsModalRef = useRef<HTMLElement>(null);
  const confirmationDialogRef = useRef<HTMLElement>(null);
  const conversationInputRef = useRef<HTMLTextAreaElement>(null);
  const conversationMessagesRef = useRef<HTMLDivElement>(null);
  const followConversationRef = useRef(true);
  const speechReadingContextRef = useRef<ConversationReadingContext | undefined>(undefined);
  const speechReadingPositionRef = useRef<ConversationReadingPosition | undefined>(undefined);
  const selectionPreviewFrameRef = useRef<number | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  const conversationRunningRef = useRef(false);
  const conversationRef = useRef<ConversationSnapshot | null>(null);
  const conversationRequestRef = useRef(0);
  const conversationTurnRef = useRef(0);
  const toolActivityIdRef = useRef(0);
  const localConversationSendsRef = useRef(new Set<string>());
  const historyRequestRef = useRef(0);
  const preparingConversationRef = useRef<{ documentFingerprint: string; request: number; promise: Promise<ConversationSnapshot> } | null>(null);
  const conversationDraftsRef = useRef(new Map<string, string>());
  const conversationDraftRef = useRef('');
  conversationDraftRef.current = conversationDraft;
  const draftSelectionRef = useRef<DraftSelection | null>(null);
  const anchorClickDownRef = useRef<{ x: number; y: number } | null>(null);
  const anchorClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredAnchorIdRef = useRef<string | null>(null);
  const drawerResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const restoredDocumentRef = useRef<string | null>(null);
  const readingStateReadyRef = useRef<string | null>(null);
  const captureReadingStateRef = useRef<(() => void) | null>(null);
  const navigationHistoryRef = useRef<Array<{ documentFingerprint: string; page: number; scrollTop: number }>>([]);
  const speechBaseDraftRef = useRef('');
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const audioWorkletRef = useRef<AudioWorkletNode | null>(null);
  const voiceChunkQueueRef = useRef(Promise.resolve());
  const speechCommittedRef = useRef('');
  const speechAutoSendRef = useRef(false);
  const speechStateRef = useRef<'idle' | 'listening' | 'transcribing'>('idle');
  const pushToTalkHeldRef = useRef(false);
  const sendConversationMessageRef = useRef<(content?: string, readingContext?: ConversationReadingContext, readingPosition?: ConversationReadingPosition) => Promise<void>>(async () => {});
  const confirmationResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const confirmationReturnFocusRef = useRef<HTMLElement | null>(null);
  const wasSplitModeRef = useRef(false);
  const pdfText = usePdfText(pdf, openedDocument?.fingerprint);
  const reading = useReadingPosition(openedDocument?.fingerprint, openedDocument?.data);
  const readingIndexes = useReadingIndexes(openedDocument?.fingerprint);
  const indexNavigation = useIndexNavigation({ bookId: openedDocument?.fingerprint, pageCount, scale, surface: pageSurfaceRef, epub: epubReaderRef, setScale, setPage: setCurrentPage });
  useEffect(() => { setReadingNavigation(null); }, [openedDocument?.fingerprint]);
  const focusLayoutRef = useRef<{ drawer: DrawerMode } | null>(null);
  const focusScrollRef = useRef<{ fingerprint?: string; pageIndex: number; offset: number; left: number } | null>(null);
  const bookIndexCancelledRef = useRef(false);

  function rememberFocusPosition() {
    const surface = pageSurfaceRef.current;
    const root = surface?.querySelector<HTMLElement>('.main-pane') ?? surface;
    const frame = getMainPageFrame(currentPage - 1);
    if (!root || !frame) return;
    focusScrollRef.current = { fingerprint: openedDocument?.fingerprint, pageIndex: currentPage - 1, offset: (root.getBoundingClientRect().top - frame.getBoundingClientRect().top) / frame.offsetHeight, left: root.scrollLeft };
  }

  const focus = useReaderFocus((enabled) => {
    if (!focusScrollRef.current) rememberFocusPosition();
    if (enabled) {
      focusLayoutRef.current = { drawer: drawerMode };
      setDrawerMode(null);
      setAnchorContextMenu(null);
    } else if (focusLayoutRef.current) {
      setDrawerMode(focusLayoutRef.current.drawer);
      focusLayoutRef.current = null;
    }
  });

  async function changeFocus(enabled: boolean) {
    if (focus.busy) return;
    rememberFocusPosition();
    if (!await focus.set(enabled)) focusScrollRef.current = null;
  }

  useLayoutEffect(() => {
    const saved = focusScrollRef.current;
    if (!saved) return;
    const restore = () => {
      if (saved.fingerprint !== openedDocumentRef.current?.fingerprint) return;
      const surface = pageSurfaceRef.current;
      const root = surface?.querySelector<HTMLElement>('.main-pane') ?? surface;
      const frame = getMainPageFrame(saved.pageIndex);
      if (root && frame) root.scrollTo({ top: root.scrollTop + frame.getBoundingClientRect().top - root.getBoundingClientRect().top + saved.offset * frame.offsetHeight, left: saved.left, behavior: 'auto' });
    };
    restore();
    const frame = window.requestAnimationFrame(restore);
    focusScrollRef.current = null;
    return () => window.cancelAnimationFrame(frame);
  }, [focus.enabled]);

  useEffect(() => {
    if (!focus.busy) document.querySelector<HTMLButtonElement>(focus.enabled ? '.focus-exit' : '.focus-enter')?.focus({ preventScroll: true });
  }, [focus.enabled, focus.busy]);

  useEffect(() => {
    if (!pdf) return;
    for (const index of new Set([currentPage - 1, ...visiblePageIndices])) {
      if (index >= 0 && index < pdf.numPages) void pdfText.load(index).catch(() => {});
    }
  }, [pdf, currentPage, visiblePageIndices, pdfText.load]);

  useEffect(() => { pdfText.clearError(); }, [pdf, currentPage, pdfText.clearError]);

  function cancelBookIndex() {
    bookIndexCancelledRef.current = true;
    pdfText.cancel();
  }

  function requestConfirmation(request: ConfirmationRequest) {
    return new Promise<boolean>((resolve) => {
      confirmationReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      confirmationResolverRef.current = resolve;
      setConfirmationRequest(request);
    });
  }

  function resolveConfirmation(confirmed: boolean) {
    confirmationResolverRef.current?.(confirmed);
    confirmationResolverRef.current = null;
    setConfirmationRequest(null);
    window.setTimeout(() => confirmationReturnFocusRef.current?.focus(), 0);
    confirmationReturnFocusRef.current = null;
  }

  function trapFocus(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  useEffect(() => {
    openedDocumentRef.current = openedDocument;
  }, [openedDocument]);

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const onSplitMainPageChange = useCallback((pageIndex: number) => {
    const page = pageIndex + 1;
    setCurrentPage((current) => current === page ? current : page);
  }, []);

  useEffect(() => {
    const enteringSplit = pinnedPageIndex !== null;
    if (enteringSplit) {
      window.requestAnimationFrame(() => pdfSplitViewRef.current?.scrollToPage(currentPage - 1, 'main'));
    } else if (wasSplitModeRef.current) {
      window.requestAnimationFrame(() => {
        const surface = pageSurfaceRef.current;
        const frame = surface?.querySelector<HTMLElement>(`.page-flow > [data-page-index="${Math.max(currentPage - 1, 0)}"]`);
        if (surface && frame) surface.scrollTo({ top: Math.max(frame.offsetTop - 24, 0), behavior: 'auto' });
      });
    }
    wasSplitModeRef.current = enteringSplit;
  }, [pinnedPageIndex]);

  useEffect(() => {
    setPinnedPageIndex(null);
  }, [openedDocument?.fingerprint]);

  function getMainPageFrame(pageIndex: number) {
    const pageSurface = pageSurfaceRef.current;
    if (!pageSurface) return null;
    const selector = `[data-page-index="${pageIndex}"]`;
    return pinnedPageIndex !== null
      ? pageSurface.querySelector<HTMLElement>(`.main-pane ${selector}`)
      : pageSurface.querySelector<HTMLElement>(`.page-flow > ${selector}`);
  }

  function scrollMainToPage(pageIndex: number, behavior: ScrollBehavior = 'smooth') {
    if (pinnedPageIndex !== null) {
      pdfSplitViewRef.current?.scrollToPage(pageIndex, 'main');
      return;
    }
    const pageSurface = pageSurfaceRef.current;
    const frame = getMainPageFrame(pageIndex);
    if (pageSurface && frame) pageSurface.scrollTo({ top: Math.max(frame.offsetTop - 24, 0), behavior: readingScrollBehavior(behavior) });
  }

  function togglePdfSplitMode() {
    setPinnedPageIndex((pageIndex) => pageIndex === null ? Math.max(currentPage - 1, 0) : null);
  }

  function jumpToPage(value: string) {
    const page = Number.parseInt(value, 10);
    if (!Number.isFinite(page) || page < 1 || page > pageCount) {
      setPageInput(String(currentPage));
      return;
    }
    scrollMainToPage(page - 1);
    setCurrentPage(page);
  }

  function fitPdfPage(mode: 'width' | 'page') {
    const surface = pageSurfaceRef.current;
    if (!pdf || !surface) return;
    const page = pageDimensions.get(Math.max(currentPage - 1, 0));
    if (!page) return;
    const pane = surface.querySelector<HTMLElement>('.pdf-pane.main-pane');
    const viewport = pane ?? surface;
    const inset = getComputedStyle(pane?.querySelector<HTMLElement>('.page-flow') ?? surface);
    const availableWidth = Math.max(1, viewport.clientWidth - parseFloat(inset.paddingLeft) - parseFloat(inset.paddingRight) - 2);
    const availableHeight = Math.max(1, viewport.clientHeight - parseFloat(inset.paddingTop) - parseFloat(inset.paddingBottom) - 2);
    const fit = mode === 'width' ? availableWidth / page.width : Math.min(availableWidth / page.width, availableHeight / page.height);
    setScale(clamp(fit, MIN_SCALE, MAX_SCALE));
  }

  useEffect(() => {
    if (!confirmationRequest) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        resolveConfirmation(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmationRequest]);

  useEffect(() => {
    speechStateRef.current = speechRecognitionState;
  }, [speechRecognitionState]);

  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId]);

  useEffect(() => {
    conversationRef.current = conversation;
  }, [conversation]);

  useEffect(() => {
    conversationRunningRef.current = conversationRunning;
  }, [conversationRunning]);

  useEffect(() => () => {
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    audioSourceRef.current?.disconnect();
    audioWorkletRef.current?.disconnect();
    void audioContextRef.current?.close();
  }, []);

  useEffect(() => window.shuding.subscribeVoiceEvents((event) => {
    const join = (left: string, right: string) => `${left}${left && right ? '\n' : ''}${right}`;
    if (event.type === 'partial') {
      setConversationDraft(join(speechBaseDraftRef.current, join(speechCommittedRef.current, event.text)));
      return;
    }
    speechCommittedRef.current = join(speechCommittedRef.current, event.text);
    setConversationDraft(join(speechBaseDraftRef.current, speechCommittedRef.current));
    if (event.type === 'final') {
      const sendAfterTranscription = speechAutoSendRef.current;
      speechAutoSendRef.current = false;
      setSpeechRecognitionState('idle');
      const transcript = join(speechBaseDraftRef.current, speechCommittedRef.current).trim();
      if (sendAfterTranscription && transcript) void sendConversationMessageRef.current(transcript, speechReadingContextRef.current, speechReadingPositionRef.current);
      speechReadingContextRef.current = undefined;
      speechReadingPositionRef.current = undefined;
    }
  }), []);

  useEffect(() => {
    draftSelectionRef.current = draftSelection;
  }, [draftSelection]);

  const clearEphemeralConversationLocal = useCallback(() => {
    conversationRequestRef.current += 1;
    if (conversationIdRef.current) conversationDraftsRef.current.set(conversationIdRef.current, conversationDraftRef.current);
    conversationIdRef.current = null;
    conversationRef.current = null;
    conversationRunningRef.current = false;
    setConversationId(null);
    setConversation(null);
    setPendingProposal(null);
    setAssistantDraft('');
    setEphemeralSummary('');
    setToolActivities([]);
    setConversationError(null);
    setSelectionActionError(null);
    setConversationRunning(false);
    setConversationDraft('');
    conversationDraftRef.current = '';
    setSavingProposal(false);
    setConversationNoteStatus(null);
  }, []);

  const activateConversation = useCallback((snapshot: ConversationSnapshot) => {
    const switching = conversationIdRef.current !== snapshot.conversationId;
    if (switching) {
      if (conversationIdRef.current) conversationDraftsRef.current.set(conversationIdRef.current, conversationDraftRef.current);
      const draft = conversationDraftsRef.current.get(snapshot.conversationId) ?? '';
      conversationDraftRef.current = draft;
      setConversationDraft(draft);
    }
    conversationIdRef.current = snapshot.conversationId;
    conversationRef.current = snapshot;
    const running = snapshot.status === 'running' || localConversationSendsRef.current.has(snapshot.conversationId);
    conversationRunningRef.current = running;
    setConversation(snapshot);
    setAgentTaskApproval(null);
    setConversationId(snapshot.conversationId);
    setConversationRunning(running);
    setPendingProposal(snapshot.pendingProposal);
    setAssistantDraft(snapshot.streamingText ?? '');
    setEphemeralSummary('');
    if (switching) {
      setToolActivities([]);
      setConversationError(null);
      followConversationRef.current = true;
      setConversationNoteStatus(null);
    }
  }, []);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 760px)');
    const update = () => {
      setCompactWindow(query.matches);
      if (query.matches) setSidebarCollapsed(true);
    };
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (drawerMode === 'ai' && aiView === 'chat') conversationInputRef.current?.focus();
  }, [drawerMode, aiView, conversationId]);

  useEffect(() => {
    if (drawerMode !== 'ai' || aiView !== 'chat') return;
    // Reopening the AI panel should always start at the newest message, even
    // when the user left this conversation scrolled up last time.
    followConversationRef.current = true;
    const list = conversationMessagesRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [aiView, conversationId, drawerMode]);

  useEffect(() => {
    const list = conversationMessagesRef.current;
    if (list && followConversationRef.current) list.scrollTop = list.scrollHeight;
  }, [assistantDraft, conversation?.messages, toolActivities, conversationRunning, aiView, drawerMode]);

  const refreshConversationSessions = useCallback(async (documentFingerprint = openedDocumentRef.current?.fingerprint) => {
    const request = ++historyRequestRef.current;
    if (!bridgeAvailable || !documentFingerprint) {
      setConversationSessions([]);
      return;
    }

    try {
      const history = await window.shuding.listConversationSessions({ documentFingerprint });
      if (request === historyRequestRef.current && openedDocumentRef.current?.fingerprint === documentFingerprint) setConversationSessions(history);
    } catch (error) {
      console.error('Unable to load conversation sessions.', error);
    }
  }, [bridgeAvailable]);

  useEffect(() => {
    if (conversation?.context.kind !== 'ephemeral-selection' || !conversationId || !bridgeAvailable) return;
    if (openedDocument?.fingerprint === conversation.context.selection.documentFingerprint) return;
    clearEphemeralConversationLocal();
  }, [bridgeAvailable, clearEphemeralConversationLocal, conversation, conversationId, openedDocument?.fingerprint]);

  const notesForAnchor = useCallback(
    (anchorId: string) => notesByAnchorId[anchorId] ?? [],
    [notesByAnchorId]
  );

  const bookNotes = useMemo(() => anchors.flatMap((anchor) =>
    (notesByAnchorId[anchor.id] ?? []).map((note) => ({ anchor, note }))
  ).sort((a, b) => b.note.updatedAt.localeCompare(a.note.updatedAt)), [anchors, notesByAnchorId]);
  const visibleNotes = activeAnchor ? bookNotes.filter(({ anchor }) => anchor.id === activeAnchor.id) : draftSelection ? [] : bookNotes;

  const refreshRecentDocuments = useCallback(async () => {
    if (!bridgeAvailable) {
      return;
    }

    try {
      setRecentDocuments(await window.shuding.listRecentDocuments());
    } catch (error) {
      console.error('Unable to load recent documents.', error);
      setRecentDocumentsError('最近文档暂时无法加载。');
    }
  }, [bridgeAvailable]);

  const activateOpenedDocument = useCallback(async (document: OpenedDocument) => {
    captureReadingStateRef.current?.();
    void reading.flush().catch(() => {});
    bookIndexCancelledRef.current = true;
    restoredDocumentRef.current = null;
    readingStateReadyRef.current = null;
    setPositionReady(null);
    setEpubLocation(null);
    setPdf(null);
    setOpenedDocument(document);
    setRecentDocumentsError(null);
    setDrawerMode(null);
    setDrawerWidth(DRAWER_DEFAULT);
    clearEphemeralConversationLocal();
    await refreshRecentDocuments();
  }, [clearEphemeralConversationLocal, refreshRecentDocuments, reading.flush]);

  const updateEpubMetadata = useCallback((metadata: { title?: string; author?: string; language?: string }) => {
    setOpenedDocument((current) => current?.kind === 'epub' ? { ...current, metadata: { ...current.metadata, ...metadata } } : current);
  }, []);

  const updateEpubLocation = useCallback((location: EpubLocation) => {
    setEpubLocation(location);
  }, []);

  useEffect(() => {
    void refreshRecentDocuments();
  }, [refreshRecentDocuments]);

  useEffect(() => {
    if (!bridgeAvailable) {
      return;
    }
    void window.shuding.getAiSettings().then((settings) => {
      setAiSettings(settings);
      setAiBaseUrl(settings.baseUrl);
      setAiModelId(settings.modelId);
    }).catch((error: unknown) => {
      console.error('Unable to load AI settings.', error);
      setAiSettingsError('AI 设置暂时无法加载。');
    });
  }, [bridgeAvailable]);

  useEffect(() => {
    if (!bridgeAvailable) {
      return;
    }
    return window.shuding.subscribeConversationEvents((event: ConversationEvent) => {
      if (event.type === 'status') void refreshConversationSessions();
      if (event.conversationId !== conversationIdRef.current) {
        return;
      }
      if (event.type === 'status') {
        setConversationRunning(event.status === 'running' || localConversationSendsRef.current.has(event.conversationId));
        if (event.status === 'idle') {
          if (localConversationSendsRef.current.has(event.conversationId)) return;
          const documentFingerprint = openedDocumentRef.current?.fingerprint;
          const request = conversationRequestRef.current;
          const turn = conversationTurnRef.current;
          if (documentFingerprint) void window.shuding.resumeConversation({ conversationId: event.conversationId, documentFingerprint }).then((snapshot) => {
            if (turn === conversationTurnRef.current && request === conversationRequestRef.current && conversationIdRef.current === event.conversationId && openedDocumentRef.current?.fingerprint === documentFingerprint) activateConversation(snapshot);
          }).catch(() => {});
        }
      } else if (event.type === 'assistant_delta') {
        setAssistantDraft((current) => current + event.delta);
      } else if (event.type === 'tool') {
        const status: ToolActivity['status'] = event.status;
        if (event.status === 'running') {
          const id = ++toolActivityIdRef.current;
          const activity: ToolActivity = { id, toolName: event.toolName, status: 'running' };
          setToolActivities((current) => [...current, activity].slice(-8));
        } else {
          setToolActivities((current) => {
            let runningIndex = -1;
            for (let index = current.length - 1; index >= 0; index -= 1) {
              if (current[index].toolName === event.toolName && current[index].status === 'running') {
                runningIndex = index;
                break;
              }
            }
            if (runningIndex < 0) return current;
            return current.map((activity, index) => index === runningIndex ? { ...activity, status } : activity);
          });
        }
      } else if (event.type === 'agent_task') {
        setConversation((current) => {
          if (!current || current.conversationId !== event.conversationId) return current;
          const tasks = current.agentTasks ?? [];
          const existing = tasks.some((task) => task.taskId === event.task.taskId);
          const updated = { ...current, agentTasks: existing ? tasks.map((task) => task.taskId === event.task.taskId ? event.task : task) : [...tasks, event.task] };
          conversationRef.current = updated;
          return updated;
        });
      } else if (event.type === 'codex_approval_request') {
        setAgentTaskApproval(event.task);
      } else if (event.type === 'proposal') {
        setPendingProposal(event.proposal);
      } else if (event.type === 'context_anchor') {
        if (event.anchor.documentFingerprint !== openedDocumentRef.current?.fingerprint) return;
        setConversation((current) => current && current.conversationId === event.conversationId ? {
          ...current,
          activeContextAnchorId: event.anchor.id,
          contextAnchors: current.contextAnchors.some((anchor) => anchor.id === event.anchor.id)
            ? current.contextAnchors
            : [...current.contextAnchors, event.anchor]
        } : current);
      } else if (event.type === 'index_consent') {
        setBookIndexConsent(event);
      } else if (event.type === 'reading_navigation') {
        if (event.result.documentFingerprint !== openedDocumentRef.current?.fingerprint) return;
        setReadingNavigation(event.result);
        void readingIndexes.refresh();
        if (event.result.action !== 'index') indexNavigation.navigate(event.result.destination);
      } else if (event.type === 'navigate_to_page') {
        if (event.documentFingerprint !== openedDocumentRef.current?.fingerprint) return;
        const page = Math.max(1, Math.min(pageCount || event.page, event.page));
        const pageFrame = getMainPageFrame(page - 1);
        if (pageFrame && pageSurfaceRef.current) {
          navigationHistoryRef.current = [
            ...navigationHistoryRef.current,
            {
              documentFingerprint: openedDocumentRef.current?.fingerprint ?? event.documentFingerprint,
              page: currentPage,
              scrollTop: pageSurfaceRef.current.scrollTop
            }
          ].slice(-20);
          scrollMainToPage(page - 1);
          setCurrentPage(page);
          setNavigationNotice({ page, reason: event.reason });
          window.setTimeout(() => setNavigationNotice(null), 5_000);
          if (event.quote) {
            const focusTarget = (attempt: number) => {
              const target = findTextLayerTarget(pageFrame, event.quote ?? '');
              if (target) {
                target.scrollIntoView({ behavior: readingScrollBehavior(), block: 'center', inline: 'nearest' });
                target.classList.add('ai-navigation-target');
                window.setTimeout(() => target.classList.remove('ai-navigation-target'), 2_500);
              } else if (attempt < 3) {
                window.setTimeout(() => focusTarget(attempt + 1), 350);
              }
            };
            window.setTimeout(() => focusTarget(0), 350);
          }
        }
      } else if (event.type === 'error') {
        setConversationError(event.message);
      }
    });
  }, [activateConversation, bridgeAvailable, pageCount, refreshConversationSessions, indexNavigation.navigate, readingIndexes.refresh]);

  function navigateToContextAnchor(anchor: ConversationAnchor) {
    if (anchor.documentFingerprint !== openedDocumentRef.current?.fingerprint) return;
    const pageSurface = pageSurfaceRef.current;
    const pageFrame = getMainPageFrame(anchor.pageIndex);
    if (!pageSurface || !pageFrame) return;
    navigationHistoryRef.current = [...navigationHistoryRef.current, { documentFingerprint: anchor.documentFingerprint, page: currentPage, scrollTop: pageSurface.scrollTop }].slice(-20);
    scrollMainToPage(anchor.pageIndex);
    setCurrentPage(anchor.pageIndex + 1);
    setNavigationNotice({ page: anchor.pageIndex + 1, reason: '查看对话锚点原文' });
    window.setTimeout(() => setNavigationNotice(null), 3_000);
    const focusTarget = (attempt: number) => {
      if (openedDocumentRef.current?.fingerprint !== anchor.documentFingerprint) return;
      const target = findTextLayerTarget(pageFrame, anchor.quote);
      if (target) target.scrollIntoView({ behavior: readingScrollBehavior(), block: 'center', inline: 'nearest' });
      else if (attempt < 3) window.setTimeout(() => focusTarget(attempt + 1), 350);
    };
    window.setTimeout(() => focusTarget(0), 350);
  }

  function restorePreviousReadingPosition() {
    const currentDocumentFingerprint = openedDocumentRef.current?.fingerprint;
    const previous = navigationHistoryRef.current.pop();
    if (!previous || previous.documentFingerprint !== currentDocumentFingerprint) return;
    const pageSurface = pageSurfaceRef.current;
    const pageFrame = getMainPageFrame(previous.page - 1);
    if (!pageSurface || !pageFrame) return;
    if (pinnedPageIndex !== null) scrollMainToPage(previous.page - 1);
    else pageSurface.scrollTo({ top: Math.max(previous.scrollTop, 0), behavior: readingScrollBehavior() });
    setCurrentPage(previous.page);
    setNavigationNotice({ page: previous.page, reason: '已返回上一个阅读位置' });
    window.setTimeout(() => setNavigationNotice(null), 3_000);
  }

  useEffect(() => {
    navigationHistoryRef.current = [];
  }, [openedDocument?.fingerprint]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' || (!event.altKey && !event.ctrlKey && !event.metaKey)) return;
      if (navigationHistoryRef.current.length === 0) return;
      event.preventDefault();
      restorePreviousReadingPosition();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  async function respondToBookIndexConsent(allowed: boolean) {
    const request = bookIndexConsent;
    if (!request || !bridgeAvailable) return;
    setBookIndexConsent(null);
    if (!allowed) {
      await window.shuding.setBookIndexConsent({ documentFingerprint: request.documentFingerprint, allowed: false });
      setBookIndexStatus('declined');
      return;
    }
    if (openedDocumentRef.current?.fingerprint !== request.documentFingerprint) {
      setConversationError('当前书籍已更改，无法建立索引。');
      return;
    }
    if (typeof window.shuding.prepareBookKnowledge === 'function') {
      try { await window.shuding.setBookIndexConsent({ documentFingerprint: request.documentFingerprint, allowed: true }); await window.shuding.prepareBookKnowledge(request.documentFingerprint); setBookIndexStatus('building'); }
      catch (failure) { setConversationError(failure instanceof Error ? failure.message : String(failure)); }
      return;
    }
    if (!pdf) return;
    if (buildingBookIndex) return;
    bookIndexCancelledRef.current = false;
    setBuildingBookIndex(true);
    setBookIndexProgress({ current: 0, total: pdf.numPages, phase: 'extracting' });
    try {
      await window.shuding.setBookIndexConsent({ documentFingerprint: request.documentFingerprint, allowed: true });
      const chunks: Array<{ documentFingerprint: string; pageIndex: number; chunkIndex: number; text: string }> = [];
      for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex += 1) {
        if (bookIndexCancelledRef.current || openedDocumentRef.current?.fingerprint !== request.documentFingerprint) throw new Error('已取消建立索引');
        const { text } = await pdfText.read(pageIndex, true);
        if (bookIndexCancelledRef.current || openedDocumentRef.current?.fingerprint !== request.documentFingerprint) throw new Error('已取消建立索引');
        setBookIndexProgress({ current: pageIndex + 1, total: pdf.numPages, phase: 'extracting' });
        // Bound Chinese passages as well as space-delimited prose.
        const segments = text.match(/[\s\S]{1,1200}/gu) ?? [];
        for (let chunkIndex = 0; chunkIndex < segments.length; chunkIndex += 1) {
          const chunkText = segments[chunkIndex].trim();
          if (chunkText) chunks.push({ documentFingerprint: request.documentFingerprint, pageIndex, chunkIndex, text: chunkText });
        }
      }
      if (openedDocumentRef.current?.fingerprint !== request.documentFingerprint) return;
      if (!chunks.length) throw new Error('未提取到文字，未建立索引。可先对扫描页重试文字识别');
      setBookIndexProgress({ current: pdf.numPages, total: pdf.numPages, phase: 'saving' });
      await window.shuding.indexDocumentChunks(chunks);
      if (openedDocumentRef.current?.fingerprint === request.documentFingerprint) {
        setBookIndexStatus('ready');
        setConversationError(null);
      }
    } catch (error: unknown) {
      await window.shuding.resetBookIndexStatus(request.documentFingerprint).catch(() => {});
      if (openedDocumentRef.current?.fingerprint === request.documentFingerprint) {
        setBookIndexStatus('missing');
        setConversationError(`书籍索引未完成：${error instanceof Error ? error.message : '未知错误'}`);
      }
    } finally {
      setBuildingBookIndex(false);
      setBookIndexProgress(null);
    }
  }

  async function resolveCodexTask(approved: boolean) {
    const task = agentTaskApproval;
    if (!task || !bridgeAvailable || resolvingAgentTask) return;
    setResolvingAgentTask(true);
    try {
      await window.shuding.resolveAgentTask({ taskId: task.taskId, approved });
      setAgentTaskApproval(null);
    } catch (error) {
      const details = error instanceof Error ? error.message : '未知错误';
      setConversationError(`无法更新 Codex 任务：${details}`);
    } finally {
      setResolvingAgentTask(false);
    }
  }

  useEffect(() => {
    if (!settingsOpen) return;
    const frame = window.requestAnimationFrame(() => settingsModalRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [settingsOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || confirmationRequest || agentTaskApproval) return;
      if (event.key !== 'Escape') {
        return;
      }
      if (settingsOpen) {
        setSettingsOpen(false);
        window.setTimeout(() => settingsTriggerRef.current?.focus(), 0);
        return;
      }
      if (screenshotSelectionMode) return;
      if (!focus.enabled && compactWindow && !sidebarCollapsed) {
        setSidebarCollapsed(true);
        return;
      }
      if (anchorContextMenu) {
        setAnchorContextMenu(null);
        return;
      }
      if (drawerMode) {
        setDrawerMode(null);
        return;
      }
      if (focus.enabled && !draftSelection && !window.getSelection()?.toString()) {
        void changeFocus(false);
        return;
      }
      draftSelectionRef.current = null;
      setDraftSelection(null);
      setSelectionActionPosition(null);
      window.getSelection()?.removeAllRanges();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anchorContextMenu, drawerMode, settingsOpen, compactWindow, sidebarCollapsed, confirmationRequest, agentTaskApproval, focus.enabled, focus.busy, draftSelection, screenshotSelectionMode]);

  useEffect(() => {
    if (!pdf) {
      return;
    }

    const updatePreview = () => {
      if (selectionPreviewFrameRef.current !== null) {
        return;
      }
      selectionPreviewFrameRef.current = window.requestAnimationFrame(() => {
        selectionPreviewFrameRef.current = null;
        const selection = window.getSelection();
        const geometry = selection ? getSelectionGeometry(selection) : null;
        if (!geometry) {
          setSelectionPreview((current) => current ? null : current);
          return;
        }

        const rects = normalizeSelectionRects(geometry);
        setSelectionPreview((current) => hasSameSelectionPreview(current, geometry.pageIndex, rects)
          ? current
          : { pageIndex: geometry.pageIndex, rects });
      });
    };

    document.addEventListener('selectionchange', updatePreview);
    return () => {
      document.removeEventListener('selectionchange', updatePreview);
      if (selectionPreviewFrameRef.current !== null) {
        window.cancelAnimationFrame(selectionPreviewFrameRef.current);
        selectionPreviewFrameRef.current = null;
      }
    };
  }, [pdf]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!draftSelection || !(event.target instanceof Element)) {
        return;
      }
      if (event.target.closest('.text-layer, .selection-action-bar, .drawer')) {
        return;
      }

      setDraftSelection(null);
      setSelectionPreview(null);
      setSelectionActionPosition(null);
      setSelectionActionError(null);
      window.getSelection()?.removeAllRanges();
    };

    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [draftSelection]);

  useEffect(() => {
    if (!anchorContextMenu) return;
    const closeMenu = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.anchor-context-menu')) return;
      setAnchorContextMenu(null);
    };
    document.addEventListener('pointerdown', closeMenu);
    return () => document.removeEventListener('pointerdown', closeMenu);
  }, [anchorContextMenu]);

  const activateAnchor = useCallback((anchor: Anchor, shouldScroll = true, note?: Note, draftBody?: string) => {
    setActiveAnchor(anchor);
    setDraftSelection(null);
    setSelectionText(anchor.quote);
    const anchorNotes = notesByAnchorId[anchor.id] ?? [];
    setNoteBody(draftBody ?? note?.body ?? anchorNotes.at(-1)?.body ?? '');
    setNoteEditorOpen(Boolean(draftBody));

    if (!shouldScroll) {
      return;
    }

    const pageFrame = getMainPageFrame(anchor.pageIndex);
    if (pageFrame) scrollMainToPage(anchor.pageIndex);
  }, [notesByAnchorId]);

  const onViewportChange = useCallback((pageIndex: number, isVisible: boolean) => {
    setVisiblePageIndices((current) => {
      const hasPage = current.has(pageIndex);
      if (hasPage === isVisible) {
        return current;
      }

      const next = new Set(current);
      if (isVisible) {
        next.add(pageIndex);
      } else {
        next.delete(pageIndex);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const pageSurface = pageSurfaceRef.current;
    if (!pageSurface || pageCount === 0) return;

    let frame = 0;
    const updateCurrentPage = () => {
      frame = 0;
      const surfaceTop = pageSurface.getBoundingClientRect().top;
      const frames = Array.from(pageSurface.querySelectorAll<HTMLElement>('[data-page-index]'));
      let current = 1;
      for (const pageFrame of frames) {
        const pageIndex = Number(pageFrame.dataset.pageIndex);
        if (Number.isInteger(pageIndex) && pageFrame.getBoundingClientRect().top <= surfaceTop + 32) {
          current = pageIndex + 1;
        } else {
          break;
        }
      }
      setCurrentPage((previous) => previous === current ? previous : current);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(updateCurrentPage);
    };

    updateCurrentPage();
    pageSurface.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      pageSurface.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [pageCount, scale]);

  useEffect(() => {
    const findAnchorElement = (x: number, y: number): HTMLElement | null => {
      const candidates = Array.from(document.querySelectorAll<HTMLElement>('.anchor-highlight'));
      let match: HTMLElement | null = null;
      let matchArea = Number.POSITIVE_INFINITY;
      for (const element of candidates) {
        const rect = element.getBoundingClientRect();
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
          continue;
        }
        const area = rect.width * rect.height;
        if (area < matchArea) {
          match = element;
          matchArea = area;
        }
      }
      return match;
    };

    const activateFromClick = (element: HTMLElement) => {
      const anchorId = element.dataset.anchorId;
      if (!anchorId) return;
      const anchor = anchors.find((item) => item.id === anchorId);
      if (!anchor) return;
      activateAnchor(anchor, false);
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const target = event.target;
      if (target instanceof Element && target.closest('.text-layer, .drawer, .selection-action-bar')) {
        anchorClickDownRef.current = { x: event.clientX, y: event.clientY };
      } else {
        anchorClickDownRef.current = null;
      }
    };

    const onMouseUp = (event: MouseEvent) => {
      const down = anchorClickDownRef.current;
      anchorClickDownRef.current = null;
      if (!down) return;
      const distance = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      if (distance > 6) return;
      const element = findAnchorElement(event.clientX, event.clientY);
      if (!element) return;
      if (anchorClickTimerRef.current !== null) clearTimeout(anchorClickTimerRef.current);
      anchorClickTimerRef.current = setTimeout(() => {
        anchorClickTimerRef.current = null;
        const fresh = findAnchorElement(event.clientX, event.clientY);
        if (fresh) activateFromClick(fresh);
      }, 220);
    };

    const onDoubleClick = () => {
      if (anchorClickTimerRef.current !== null) {
        clearTimeout(anchorClickTimerRef.current);
        anchorClickTimerRef.current = null;
      }
    };

    const onMouseMove = (event: MouseEvent) => {
      if (anchorHoverTimerRef.current !== null) clearTimeout(anchorHoverTimerRef.current);
      anchorHoverTimerRef.current = setTimeout(() => {
        anchorHoverTimerRef.current = null;
        const element = findAnchorElement(event.clientX, event.clientY);
        document.querySelectorAll('.page-frame').forEach((frame) => {
          frame.classList.toggle('has-highlight-hover', false);
        });
        const frame = element?.closest('.page-frame');
        if (frame) frame.classList.add('has-highlight-hover');
        const anchorId = element?.dataset.anchorId ?? null;
        if (hoveredAnchorIdRef.current !== anchorId) {
          hoveredAnchorIdRef.current = anchorId;
          setHoveredAnchorId(anchorId);
        }
      }, 0);
    };

    const onContextMenu = (event: MouseEvent) => {
      const element = findAnchorElement(event.clientX, event.clientY);
      if (!element) return;
      const anchorId = element.dataset.anchorId;
      const anchor = anchors.find((item) => item.id === anchorId);
      if (!anchorId || !anchor) return;

      event.preventDefault();
      activateAnchor(anchor, false);
      setAnchorContextMenu({
        anchorId,
        left: clamp(event.clientX, 8, Math.max(8, window.innerWidth - 190)),
        top: clamp(event.clientY, 8, Math.max(8, window.innerHeight - 220))
      });
    };

    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('dblclick', onDoubleClick);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('contextmenu', onContextMenu);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('dblclick', onDoubleClick);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('contextmenu', onContextMenu);
      if (anchorClickTimerRef.current !== null) clearTimeout(anchorClickTimerRef.current);
      if (anchorHoverTimerRef.current !== null) clearTimeout(anchorHoverTimerRef.current);
    };
  }, [activateAnchor, anchors]);

  const summary = useMemo(() => normalizeQuote(selectionText), [selectionText]);
  const latestAnswer = conversation?.messages.filter((message) => message.role === 'assistant' && message.content.trim()).at(-1);
  const renderedConversationMessages = conversation?.messages.filter((message) => (
    message.role !== 'toolResult' && (message.role !== 'assistant' || message.content.trim().length > 0 || message.interrupted)
  )) ?? [];
  const latestUserMessageId = [...renderedConversationMessages].reverse().find((message) => message.role === 'user')?.id;
  const transcriptMessages: Array<ConversationMessage & { streaming?: boolean }> = assistantDraft
    ? [...renderedConversationMessages, { id: 'streaming-answer', role: 'assistant', content: assistantDraft, createdAt: '', streaming: true }]
    : renderedConversationMessages;
  const latestNoteSource = conversation?.contextAnchors.find((anchor) => anchor.id === conversation.activeContextAnchorId) ?? conversation?.contextAnchors.at(-1);
  const pageRenderPriorities = useMemo(() => {
    if (pageCount === 0) {
      return new Map<number, number>();
    }

    const visiblePages = Array.from(visiblePageIndices);
    const currentPageIndex = Math.min(Math.max(currentPage - 1, 0), pageCount - 1);
    const primaryPageIndex = visiblePageIndices.has(currentPageIndex)
      ? currentPageIndex
      : visiblePages[0] ?? currentPageIndex;
    // Keep the reading page mounted even when intersection updates briefly report no visible pages.
    const centers = [currentPageIndex, ...visiblePages.filter((pageIndex) => pageIndex !== currentPageIndex)];
    const candidates = new Set<number>();

    for (const pageIndex of centers) {
      const start = Math.max(0, pageIndex - PAGE_WINDOW_RADIUS);
      const end = Math.min(pageCount - 1, pageIndex + PAGE_WINDOW_RADIUS);
      for (let index = start; index <= end; index += 1) {
        candidates.add(index);
      }
    }

    return new Map(
      Array.from(candidates)
        .sort((left, right) => {
          const leftDistance = Math.abs(left - primaryPageIndex);
          const rightDistance = Math.abs(right - primaryPageIndex);
          if (leftDistance !== rightDistance) {
            return leftDistance - rightDistance;
          }
          return left - right;
        })
        .map((pageIndex, priority) => [pageIndex, priority])
    );
  }, [currentPage, pageCount, visiblePageIndices]);

  useEffect(() => {
    if (!pdf) {
      return;
    }

    const onMouseUp = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.drawer, .selection-action-bar')) {
        return;
      }
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) {
        setDraftSelection(null);
        setSelectionPreview(null);
        setSelectionActionPosition(null);
        return;
      }

      const text = selection.toString().trim();
      if (!text) {
        setDraftSelection(null);
        setSelectionPreview(null);
        setSelectionActionPosition(null);
        return;
      }

      const geometry = getSelectionGeometry(selection);
      if (!geometry) {
        setSelectionPreview(null);
        return;
      }

      const { pageBounds, selectedRect } = geometry;
      const left = Math.max(selectedRect.left, pageBounds.left);
      const top = Math.max(selectedRect.top, pageBounds.top);
      const right = Math.min(selectedRect.right, pageBounds.right);
      const bottom = Math.min(selectedRect.bottom, pageBounds.bottom);
      if (right <= left || bottom <= top) {
        setSelectionPreview(null);
        return;
      }

      const pageRect: PageRect = {
        x: left - pageBounds.left,
        y: top - pageBounds.top,
        width: right - left,
        height: bottom - top
      };

      const normalizedRect: NormalizedRect = {
        x: pageRect.x / Math.max(pageBounds.width, 1),
        y: pageRect.y / Math.max(pageBounds.height, 1),
        width: pageRect.width / Math.max(pageBounds.width, 1),
        height: pageRect.height / Math.max(pageBounds.height, 1)
      };
      const normalizedRects = normalizeSelectionRects(geometry);
      if (normalizedRects.length === 0) {
        setSelectionPreview(null);
        return;
      }

      const nextSelection: PdfSelection = {
        quote: text,
        pageIndex: geometry.pageIndex,
        pageRect,
        normalizedRect,
        normalizedRects
      };

      const documentId = openedDocumentRef.current?.fingerprint;
      if (!documentId) {
        return;
      }

       setSelectionText(text);
       setActiveAnchor(null);
       const textLayer = pageSurfaceRef.current?.querySelector(`[data-page-index="${geometry.pageIndex}"] .text-layer`);
       const readingContext = textLayer && selection.rangeCount ? selectionReadingContext(textLayer, selection.getRangeAt(0)) : undefined;
       const kind = textLayer?.getAttribute('data-ocr') === 'true' ? 'ocr' : 'text';
       draftSelectionRef.current = { ...nextSelection, documentId, kind, ...readingContext };
       setDraftSelection({ ...nextSelection, documentId, kind, ...readingContext });
       setSelectionPreview({ pageIndex: geometry.pageIndex, rects: normalizedRects });
       setNoteBody('');
       setNoteSaveError(null);
       setNoteSaved(false);
       setSelectionActionError(null);
       setSelectionActionPosition({
         left: Math.min(Math.max(selectedRect.left + selectedRect.width / 2, 112), window.innerWidth - 112),
         top: Math.max(selectedRect.top - 10, 12)
       });
    };

    document.addEventListener('mouseup', onMouseUp);
    return () => document.removeEventListener('mouseup', onMouseUp);
  }, [pdf]);

  useEffect(() => {
    if (!openedDocument) {
      setPdf(null);
      setPageCount(0);
      setPageDimensions(new Map());
      setVisiblePageIndices(new Set());
      setCurrentPage(1);
      setScale(DEFAULT_SCALE);
      restoredDocumentRef.current = null;
      readingStateReadyRef.current = null;
       setAnchors([]);
       setNotesByAnchorId({});
        setActiveAnchor(null);
        setDraftSelection(null);
        setNoteBody('');
        setSelectionActionPosition(null);
       return;
    }

    let cancelled = false;
    if (openedDocument.kind !== 'pdf') {
      setPdf(null);
      setPageCount(0);
      setPageDimensions(new Map());
      setVisiblePageIndices(new Set());
      setCurrentPage(1);
      setScale(DEFAULT_SCALE);
      restoredDocumentRef.current = null;
      readingStateReadyRef.current = null;
      return;
    }

    void (async () => {
      const loaded = await getDocument({ data: openedDocument.data }).promise;
      const dimensions = new Map<number, PageDimensions>();
      for (let pageNumber = 1; pageNumber <= loaded.numPages; pageNumber += 1) {
        const page = await loaded.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1 });
        page.cleanup();
        dimensions.set(pageNumber - 1, { width: viewport.width, height: viewport.height });
      }

      if (!cancelled) {
        setPageDimensions(dimensions);
        setVisiblePageIndices(new Set());
        setPdf(loaded);
        setPageCount(loaded.numPages);
        setCurrentPage(1);
        readingStateReadyRef.current = null;
      }
    })().catch((error: unknown) => {
      if (!cancelled) {
        console.error('Unable to open PDF document.', error);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [openedDocument]);

  useEffect(() => {
    if (!openedDocument) {
      setConversationSessions([]);
      setBookIndexStatus('missing');
      return;
    }
    void refreshConversationSessions(openedDocument.fingerprint);
    void window.shuding.getBookIndexStatus(openedDocument.fingerprint).then(setBookIndexStatus).catch((error: unknown) => {
      console.error('Unable to load book index status.', error);
    });
  }, [openedDocument, refreshConversationSessions]);

  useEffect(() => {
    if (!pdf || !openedDocument || !reading.loaded) {
      return;
    }
    const fingerprint = openedDocument.fingerprint;
    if (restoredDocumentRef.current === fingerprint) {
      return;
    }
    let cancelled = false;
    const state = reading.initial;
    const restore = () => {
      if (cancelled || openedDocumentRef.current?.fingerprint !== fingerprint) {
        return;
      }
      if (!state) {
        restoredDocumentRef.current = fingerprint;
        readingStateReadyRef.current = fingerprint;
        setPositionReady(fingerprint);
        return;
      }
      if (state.scale >= MIN_SCALE && state.scale <= MAX_SCALE) {
        setScale(state.scale);
      }
      if (state.currentPage >= 1 && state.currentPage <= pageCount) {
        setCurrentPage(state.currentPage);
      }
      const restoreScroll = () => {
        if (cancelled || openedDocumentRef.current?.fingerprint !== fingerprint) return;
        const pageSurface = pageSurfaceRef.current;
        if (pageSurface) {
          const pageFrame = pageSurface.querySelector<HTMLElement>(`[data-page-index="${state.currentPage - 1}"]`);
          const pageOffset = typeof state.pageOffset === 'number' && Number.isFinite(state.pageOffset)
            ? Math.max(0, Math.min(1, state.pageOffset))
            : null;
          const restoredTop = pageFrame && pageOffset !== null
            ? pageFrame.offsetTop + pageOffset * pageFrame.offsetHeight
            : state.scrollTop ?? 0;
          pageSurface.scrollTo({ top: Math.max(restoredTop, 0), behavior: 'auto' });
        }
        restoredDocumentRef.current = fingerprint;
        readingStateReadyRef.current = fingerprint;
        setPositionReady(fingerprint);
      };
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(restoreScroll);
      });
    };
    restore();
    return () => {
      cancelled = true;
    };
  }, [pdf, openedDocument?.fingerprint, pageCount, reading.loaded, reading.initial]);

  useEffect(() => {
    if (!openedDocument || !pdf || !bridgeAvailable || !reading.loaded || positionReady !== openedDocument.fingerprint) {
      return;
    }
    const fingerprint = openedDocument.fingerprint;
    const surface = pageSurfaceRef.current;
    const root = surface?.querySelector<HTMLElement>('.main-pane') ?? surface;
    if (!root || !pageCount) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const capture = () => {
      clearTimeout(timer);
      timer = undefined;
      if (openedDocumentRef.current?.fingerprint !== fingerprint) return;
      const top = root.getBoundingClientRect().top;
      const frames = Array.from(root.querySelectorAll<HTMLElement>('.page-flow > .page-frame'));
      let frame = frames[0];
      for (const candidate of frames) {
        if (candidate.getBoundingClientRect().top <= top + 32) frame = candidate; else break;
      }
      if (!frame || !frame.offsetHeight) return;
      const pageIndex = Number(frame.dataset.pageIndex);
      const pageOffset = Math.max(0, Math.min(1, (top - frame.getBoundingClientRect().top) / frame.offsetHeight));
      reading.stage({ documentFingerprint: fingerprint, scale, currentPage: pageIndex + 1, scrollTop: Math.max(0, root.scrollTop), pageOffset, pageCount, location: { kind: 'pdf', pageIndex, pageOffset } });
    };
    const onScroll = () => { if (!timer) timer = setTimeout(capture, 120); };
    captureReadingStateRef.current = capture;
    root.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(onScroll);
    observer.observe(root);
    const frame = window.requestAnimationFrame(() => { if (!timer) timer = setTimeout(capture, 30); });
    return () => {
      clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      root.removeEventListener('scroll', onScroll);
      if (captureReadingStateRef.current === capture) captureReadingStateRef.current = null;
    };
  }, [openedDocument?.fingerprint, pdf, scale, pageCount, bridgeAvailable, reading.loaded, reading.stage, positionReady, pinnedPageIndex]);

  useEffect(() => {
    if (openedDocument?.kind !== 'epub' || !reading.loaded) return;
    setScale(reading.initial?.scale ?? DEFAULT_SCALE);
  }, [openedDocument?.fingerprint, openedDocument?.kind, reading.loaded, reading.initial]);

  useEffect(() => {
    if (openedDocument?.kind !== 'epub' || !epubLocation || !reading.loaded) return;
    reading.stage({ documentFingerprint: openedDocument.fingerprint, scale, currentPage: 1, scrollTop: 0, location: epubLocation });
  }, [openedDocument?.fingerprint, openedDocument?.kind, epubLocation, scale, reading.loaded, reading.stage]);

  useEffect(() => {
    if (!openedDocument) {
      return;
    }

    let cancelled = false;
     setAnchors([]);
     setNotesByAnchorId({});
     setActiveAnchor(null);
     setDraftSelection(null);
     setNoteBody('');
     setSelectionActionPosition(null);

    void (async () => {
      const loadedAnchors = await window.shuding.loadAnchors(openedDocument.fingerprint);
      const loadedNotes = await window.shuding.loadNotes(loadedAnchors.map((anchor) => anchor.id));
      if (cancelled) {
        return;
      }

      const groupedNotes = loadedNotes.reduce<Record<string, Note[]>>((groups, note) => {
        (groups[note.anchorId] ??= []).push(note);
        return groups;
      }, {});
      setAnchors(loadedAnchors);
      setNotesByAnchorId(groupedNotes);
    })().catch((error: unknown) => {
      if (!cancelled) {
        console.error('Unable to load document annotations.', error);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [openedDocument]);

  async function openDocument() {
    if (!bridgeAvailable) {
      setRecentDocumentsError('桌面桥接未加载，无法打开文档。');
      return;
    }

    if (loadingDocument) return;
    setLoadingDocument(true);
    setRecentDocumentsError(null);
    try {
      const document = await window.shuding.openDocument('');
      if (document) {
        await activateOpenedDocument(document);
        if (compactWindow) setSidebarCollapsed(true);
      }
    } catch (error) {
      console.error('Unable to open document.', error);
      setRecentDocumentsError('文档无法打开。');
    } finally {
      setLoadingDocument(false);
    }
  }

  async function openRecentDocument(id: string) {
    if (!bridgeAvailable) {
      setRecentDocumentsError('桌面桥接未加载，无法打开最近文档。');
      return;
    }

    if (loadingDocument) return;
    setLoadingDocument(true);
    setRecentDocumentsError(null);
    try {
      const document = await window.shuding.openRecentDocument(id);
      if (!document) {
        setRecentDocumentsError('该文件已移动、删除或无法读取。当前文档未更改。');
        await refreshRecentDocuments();
        return;
      }

      await activateOpenedDocument(document);
      if (compactWindow) setSidebarCollapsed(true);
    } catch (error) {
      console.error('Unable to open recent document.', error);
      setRecentDocumentsError('该最近文档无法打开。当前文档未更改。');
    } finally {
      setLoadingDocument(false);
    }
  }

  async function saveCurrentNote() {
    if (!bridgeAvailable) {
      setNoteSaveError('桌面桥接未加载。请完全重启开发应用后再试。');
      return;
    }
    if (conversationRunning) {
      setNoteSaveError('请先停止当前回答，再保存笔记。');
      return;
    }

    const body = noteBody.trim();
    const currentDocumentId = openedDocumentRef.current?.fingerprint;
    if (!body) {
      setNoteSaveError('请输入笔记内容。');
      return;
    }
    if (!currentDocumentId) {
      setNoteSaveError('当前文档尚未准备好，请稍后再试。');
      return;
    }

    const selectionToSave = draftSelectionRef.current ?? draftSelection;
    const anchorToUpdate = activeAnchor;
    if ((!selectionToSave || selectionToSave.documentId !== currentDocumentId) &&
      (!anchorToUpdate || anchorToUpdate.documentId !== currentDocumentId)) {
      setNoteSaveError('当前选区已失效，请重新选中文本。');
      return;
    }

    setSaving(true);
    setNoteSaveError(null);
    setNoteSaved(false);
    let createdAnchor: Anchor | null = null;
    try {
      const currentConversation = conversationRef.current;
      const hasMatchingEphemeralConversation = Boolean(
        selectionToSave &&
        currentConversation?.context.kind === 'ephemeral-selection' &&
        currentConversation.context.selection.documentFingerprint === selectionToSave.documentId &&
        currentConversation.context.selection.pageIndex === selectionToSave.pageIndex &&
        currentConversation.context.selection.quote === selectionToSave.quote
      );

      if (hasMatchingEphemeralConversation && currentConversation) {
        const result = await window.shuding.finalizeEphemeral({
          conversationId: currentConversation.conversationId,
          documentFingerprint: currentDocumentId,
          proposalId: pendingProposal?.conversationId === currentConversation.conversationId ? pendingProposal.id : undefined,
          body
        });
        if (openedDocumentRef.current?.fingerprint !== currentDocumentId) return;
        setAnchors((current) => [...current, result.anchor]);
        if (result.note) {
          setNotesByAnchorId((current) => ({
            ...current,
            [result.note!.anchorId]: [...(current[result.note!.anchorId] ?? []), result.note!]
          }));
        }
        setActiveAnchor(result.anchor);
        setSelectionText(result.anchor.quote);
        setDraftSelection(null);
        setSelectionPreview(null);
        setSelectionActionPosition(null);
        setConversation((current) => current ? {
          ...current,
          context: { kind: 'saved-anchor', anchorId: result.anchor.id },
          pendingProposal: null
        } : current);
        setPendingProposal(null);
        setNoteEditorOpen(false);
        setNoteSaved(true);
        void refreshConversationSessions();
        return;
      }

      let anchor: Anchor;
      if (anchorToUpdate) {
        anchor = anchorToUpdate;
      } else if (selectionToSave) {
        const selection = selectionToSave;
        anchor = await window.shuding.saveAnchor({
          documentId: selection.documentId,
          pageIndex: selection.pageIndex,
          kind: selection.kind ?? 'text',
          quote: selection.quote,
          normalizedQuote: normalizeQuote(selection.quote),
          pageRect: selection.pageRect,
          normalizedRect: selection.normalizedRect,
          normalizedRects: selection.normalizedRects
        });
        createdAnchor = anchor;
      } else {
        return;
      }

      if (openedDocumentRef.current?.fingerprint !== currentDocumentId) {
        if (createdAnchor) {
          await window.shuding.deleteAnchor({ anchorId: createdAnchor.id });
          createdAnchor = null;
        }
        return;
      }

      const savedNote = await window.shuding.saveNote({ anchorId: anchor.id, body });
      if (openedDocumentRef.current?.fingerprint === currentDocumentId) {
        if (createdAnchor) {
          const savedAnchor = createdAnchor;
          setAnchors((current) => [...current, savedAnchor]);
          setActiveAnchor(anchor);
          setSelectionText(anchor.quote);
          setDraftSelection(null);
          setSelectionPreview(null);
          setSelectionActionPosition(null);
        }
        setNotesByAnchorId((current) => ({
          ...current,
          [savedNote.anchorId]: [...(current[savedNote.anchorId] ?? []), savedNote]
        }));
        setNoteEditorOpen(false);
        setNoteSaved(true);
      }
    } catch (error) {
      if (createdAnchor) {
        await window.shuding.deleteAnchor({ anchorId: createdAnchor.id }).catch((cleanupError: unknown) => {
          console.error('Unable to clean up unsaved annotation.', cleanupError);
        });
      }
      console.error('Unable to save note.', error);
      const details = error instanceof Error ? error.message : '未知错误';
      setNoteSaveError(`笔记保存失败：${details}`);
    } finally {
      setSaving(false);
    }
  }

  function openDraftNoteEditor() {
    setDrawerMode('note');
    setNoteEditorOpen(true);
    setNoteSaveError(null);
    setNoteSaved(false);
    setSelectionActionPosition(null);
  }

  async function saveDraftHighlight() {
    if (!bridgeAvailable) {
      setSelectionActionError('桌面桥接未加载，无法保存高亮。');
      return;
    }

    const selection = draftSelectionRef.current;
    const currentDocumentId = openedDocumentRef.current?.fingerprint;
    if (!selection || !currentDocumentId || selection.documentId !== currentDocumentId) {
      setSelectionActionError('所选文本已不属于当前文档。');
      return;
    }

    setSelectionActionError(null);
    try {
      const anchor = await window.shuding.saveAnchor({
        documentId: selection.documentId,
        pageIndex: selection.pageIndex,
        kind: selection.kind ?? 'text',
        quote: selection.quote,
        normalizedQuote: normalizeQuote(selection.quote),
        pageRect: selection.pageRect,
        normalizedRect: selection.normalizedRect,
        normalizedRects: selection.normalizedRects
      });

      if (openedDocumentRef.current?.fingerprint !== currentDocumentId) {
        await window.shuding.deleteAnchor({ anchorId: anchor.id });
        return;
      }

      setAnchors((current) => [...current, anchor]);
      setSelectionText(anchor.quote);
      setDraftSelection(null);
      setSelectionPreview(null);
      setSelectionActionPosition(null);
      window.getSelection()?.removeAllRanges();
    } catch (error) {
      console.error('Unable to save highlight.', error);
      const details = error instanceof Error ? error.message : '未知错误';
      setSelectionActionError(`高亮保存失败：${details}`);
    }
  }

  async function askAiAboutDraft(prompt?: string) {
    if (!bridgeAvailable) {
      setSelectionActionError('桌面桥接未加载，无法打开 AI 对话。');
      return;
    }
    const selection = draftSelection;
    const currentDocumentId = openedDocumentRef.current?.fingerprint;
    if (!selection || !currentDocumentId || selection.documentId !== currentDocumentId) {
      setSelectionActionError('所选文本已不属于当前文档。');
      return;
    }
    if (openedDocumentRef.current?.fingerprint !== currentDocumentId) return;
    setSelectionActionError(null);
    setSelectionActionPosition(null);
    setAiView('chat');
    setDrawerMode('ai');
    try {
      await ensureReadingConversation();
      if (openedDocumentRef.current?.fingerprint !== currentDocumentId) return;
      if (prompt) await sendConversationMessage(prompt, await captureSelectionContext(selection));
      else conversationInputRef.current?.focus();
    } catch (error: unknown) {
      const details = error instanceof Error ? error.message : '未知错误';
      if (draftSelectionRef.current === selection) setConversationError(`对话无法打开：${details}`);
    }
  }

  async function ensureReadingConversation() {
    const documentFingerprint = openedDocumentRef.current?.fingerprint;
    if (!bridgeAvailable || !documentFingerprint) throw new Error('请先打开一本书');
    const current = conversationRef.current;
    const currentDocument = current?.context.kind === 'document' ? current.context.documentFingerprint
      : current?.context.kind === 'ephemeral-selection' ? current.context.selection.documentFingerprint
      : current?.contextAnchors[0]?.documentFingerprint;
    if (current && currentDocument === documentFingerprint) return current;
    const pending = preparingConversationRef.current;
    if (pending?.documentFingerprint === documentFingerprint && pending.request === conversationRequestRef.current) return pending.promise;
    const request = ++conversationRequestRef.current;
    const promise = (async () => {
      const recent = await window.shuding.listConversationSessions({ documentFingerprint });
      if (request !== conversationRequestRef.current || openedDocumentRef.current?.fingerprint !== documentFingerprint) throw new Error('当前对话已更改');
      const latest = recent[0];
      const snapshot = latest
        ? await window.shuding.resumeConversation({ conversationId: latest.conversationId, documentFingerprint })
        : await window.shuding.openConversation({ kind: 'document', documentFingerprint });
      if (request !== conversationRequestRef.current || openedDocumentRef.current?.fingerprint !== documentFingerprint) throw new Error('当前对话已更改');
      activateConversation(snapshot);
      void refreshConversationSessions();
      return snapshot;
    })();
    preparingConversationRef.current = { documentFingerprint, request, promise };
    try { return await promise; }
    finally { if (preparingConversationRef.current?.promise === promise) preparingConversationRef.current = null; }
  }

  async function captureReadingContext(mode?: 'voice-page', allowOcr = true): Promise<ConversationReadingContext | undefined> {
    const documentFingerprint = openedDocumentRef.current?.fingerprint;
    if (!documentFingerprint) return undefined;
    const selection = draftSelectionRef.current;
    if (selection?.documentId === documentFingerprint) return captureSelectionContext(selection, mode);
    const readingPdf = pdf;
    const pageIndex = currentPage - 1;
    if (!readingPdf) return undefined;
    const result = allowOcr ? await pdfText.read(pageIndex, true) : pdfText.texts[pageIndex];
    const text = result?.text ?? '';
    if (openedDocumentRef.current?.fingerprint !== documentFingerprint) return undefined;
    const quote = text.slice(0, 8_000);
    return quote ? { documentFingerprint, pageIndex, quote, kind: 'page', mode } : undefined;
  }

  async function captureSelectionContext(selection: DraftSelection, mode?: 'voice-page'): Promise<ConversationReadingContext> {
    let surroundingText = selection.surroundingText;
    let selectedSentence = selection.selectedSentence;
    if (!surroundingText && pdf) {
      const { text } = await pdfText.read(selection.pageIndex);
      const start = normalizeQuote(text).indexOf(normalizeQuote(selection.quote));
      const context = start >= 0 ? extractSelectionContext(text, start, start + selection.quote.length) : { surroundingText: text.slice(0, 8_000), selectedSentence: undefined };
      surroundingText = context.surroundingText;
      selectedSentence = context.selectedSentence;
    }
    return { documentFingerprint: selection.documentId, pageIndex: selection.pageIndex, quote: selection.quote.slice(0, 8_000), surroundingText, selectedSentence, kind: 'selection', mode };
  }

  async function openConversationSession(session: ConversationSessionSummary) {
    if (!bridgeAvailable || openedDocumentRef.current?.fingerprint !== session.documentFingerprint) return;
    const request = ++conversationRequestRef.current;
    try {
      const snapshot = await window.shuding.resumeConversation({ conversationId: session.conversationId, documentFingerprint: session.documentFingerprint });
      if (request !== conversationRequestRef.current || openedDocumentRef.current?.fingerprint !== session.documentFingerprint) return;
      activateConversation(snapshot);
      setAiView('chat');
      setDrawerMode('ai');
      await refreshConversationSessions();
    } catch (error: unknown) {
      if (request !== conversationRequestRef.current || openedDocumentRef.current?.fingerprint !== session.documentFingerprint) return;
      const details = error instanceof Error ? error.message : '未知错误';
      setConversationError(`对话无法打开：${details}`);
    }
  }

  async function openDocumentConversation() {
    const documentFingerprint = openedDocumentRef.current?.fingerprint;
    if (!bridgeAvailable || !documentFingerprint) {
      setConversationError('请先打开一本书，再开始对话。');
      return;
    }
    setAiView('chat');
    setDrawerMode('ai');
    try {
      await ensureReadingConversation();
      conversationInputRef.current?.focus();
    } catch (error: unknown) {
      setConversationError(`对话无法打开：${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  async function openFreshDocumentConversation() {
    const documentFingerprint = openedDocumentRef.current?.fingerprint;
    if (!bridgeAvailable || !documentFingerprint) return;
    const request = ++conversationRequestRef.current;
    try {
      const snapshot = await window.shuding.openConversation({ kind: 'document', documentFingerprint, fresh: true });
      if (request !== conversationRequestRef.current || openedDocumentRef.current?.fingerprint !== documentFingerprint) return;
      activateConversation(snapshot);
      setAiView('chat');
      setDrawerMode('ai');
      await refreshConversationSessions();
    } catch (error: unknown) {
      if (request !== conversationRequestRef.current || openedDocumentRef.current?.fingerprint !== documentFingerprint) return;
      setConversationError(`新建对话失败：${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  async function retryBookIndexConsent() {
    const documentFingerprint = openedDocumentRef.current?.fingerprint;
    if (!documentFingerprint || !bridgeAvailable) return;
    try {
      await window.shuding.resetBookIndexStatus(documentFingerprint);
      setBookIndexStatus('missing');
      setBookIndexConsent({ conversationId: conversationIdRef.current ?? '', documentFingerprint, estimatedDiskBytes: 0 });
    } catch (error: unknown) {
      setConversationError(`无法重新请求索引授权：${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  async function copyDraftSelection() {
    if (!draftSelection) {
      return;
    }
    try {
      await navigator.clipboard.writeText(draftSelection.quote);
      setSelectionActionError(null);
      setSelectionActionPosition(null);
    } catch (error) {
      console.error('Unable to copy selected text.', error);
      setSelectionActionError('无法复制所选文本。');
    }
  }

  async function copyAnchorQuote(anchor: Anchor) {
    try {
      await navigator.clipboard.writeText(anchor.quote);
      setSelectionActionError(null);
    } catch (error) {
      console.error('Unable to copy anchor text.', error);
      setSelectionActionError('无法复制高亮文本。');
    } finally {
      setAnchorContextMenu(null);
    }
  }

  async function copyAssistantMessage(message: ConversationMessage) {
    if (!message.content.trim()) return;
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedMessageId(message.id);
      window.setTimeout(() => setCopiedMessageId((current) => current === message.id ? null : current), 1600);
    } catch {
      setConversationError('复制回答失败，请手动选择文本复制');
    }
  }

  function openAnchorNotes(anchor: Anchor) {
    activateAnchor(anchor, false);
    setDrawerMode('note');
    setAnchorContextMenu(null);
  }

  async function openAnchorConversation(anchor: Anchor) {
    activateAnchor(anchor, false);
    setAiView('chat');
    setDrawerMode('ai');
    setAnchorContextMenu(null);
    if (!bridgeAvailable) {
      setConversationError('桌面桥接未加载，无法打开 AI 对话。');
      return;
    }
    try {
      await ensureReadingConversation();
      if (openedDocumentRef.current?.fingerprint !== anchor.documentId) return;
      const selection: DraftSelection = { documentId: anchor.documentId, pageIndex: anchor.pageIndex, kind: anchor.kind === 'ocr' ? 'ocr' : 'text', quote: anchor.quote, pageRect: anchor.pageRect, normalizedRect: anchor.normalizedRect, normalizedRects: anchor.normalizedRects ?? [anchor.normalizedRect] };
      draftSelectionRef.current = selection;
      setDraftSelection(selection);
      conversationInputRef.current?.focus();
    } catch (error: unknown) {
      setConversationError(`对话无法打开：${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  function toggleDocumentConversation() {
    if (drawerMode === 'ai') {
      setDrawerMode(null);
      return;
    }
    void openDocumentConversation();
  }

  function toggleDrawer(mode: Exclude<DrawerMode, null>) {
    setDrawerMode((current) => {
      const next = current === mode ? null : mode;
      if (next === 'ai') {
        setAiView(conversation ? 'chat' : 'list');
      }
      return next;
    });
    if (mode === 'ai') void refreshConversationSessions();
  }

  function startDrawerResize(event: React.PointerEvent<HTMLDivElement>) {
    drawerResizeRef.current = { startX: event.clientX, startWidth: drawerWidth };
    setIsResizingDrawer(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrawerResize(event: React.PointerEvent<HTMLDivElement>) {
    const drag = drawerResizeRef.current;
    if (!drag) return;
    const delta = event.clientX - drag.startX;
    setDrawerWidth(clamp(drag.startWidth - delta, DRAWER_MIN, DRAWER_MAX));
  }

  function endDrawerResize(event: React.PointerEvent<HTMLDivElement>) {
    drawerResizeRef.current = null;
    setIsResizingDrawer(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function closeSettings() {
    void flushAppearance();
    setSettingsOpen(false);
    window.setTimeout(() => settingsTriggerRef.current?.focus(), 0);
  }

  async function deleteCurrentAnchor(anchor: Anchor) {
    const hasNotes = notesForAnchor(anchor.id).length > 0;
    if (hasNotes && !await requestConfirmation({ title: '删除这条高亮？', message: '关联笔记会一并删除，AI 对话历史会保留。此操作无法撤销。', confirmLabel: '删除高亮' })) {
      return;
    }

    await window.shuding.deleteAnchorCascade({ anchorId: anchor.id });
    if (openedDocumentRef.current?.fingerprint !== anchor.documentId) {
      return;
    }

    setAnchors((current) => current.filter((candidate) => candidate.id !== anchor.id));
    setNotesByAnchorId((current) => {
      const next = { ...current };
      delete next[anchor.id];
      return next;
    });
    if (conversationRef.current?.context.kind === 'saved-anchor' && conversationRef.current.context.anchorId === anchor.id) {
      const id = conversationIdRef.current;
      if (id) {
        const snapshot = await window.shuding.resumeConversation({ conversationId: id, documentFingerprint: anchor.documentId });
        if (conversationIdRef.current === id && openedDocumentRef.current?.fingerprint === anchor.documentId) activateConversation(snapshot);
      }
    }
    if (activeAnchor?.id === anchor.id) {
      setActiveAnchor(null);
      setSelectionText('选中一句话后在这里生成锚点');
      setNoteBody('');
    }
    void refreshConversationSessions();
  }

  async function saveAiConfiguration() {
    if (!bridgeAvailable) {
      return;
    }
    setSavingAiSettings(true);
    setAiSettingsSaved(false);
    setAiSettingsError(null);
    try {
      const settings = await window.shuding.saveAiSettings({
        baseUrl: aiBaseUrl,
        modelId: aiModelId,
        ...(aiApiKey ? { apiKey: aiApiKey } : {})
      });
      setAiSettings(settings);
      setAiApiKey('');
      setAiSettingsSaved(true);
    } catch (error: unknown) {
      const details = error instanceof Error ? error.message : '未知错误';
      setAiSettingsError(`AI 设置保存失败：${details}`);
    } finally {
      setSavingAiSettings(false);
    }
  }

  function addConversationImages(files: FileList | File[]) {
    const next = Array.from(files).filter((file) => file.type.startsWith('image/')).slice(0, 4 - conversationImages.length);
    if (next.length === 0) return;
    next.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        if (comma < 0) return;
        setConversationImages((current) => current.length >= 4 ? current : [...current, { data: result.slice(comma + 1), mimeType: file.type, url: result, name: file.name }]);
      };
      reader.readAsDataURL(file);
    });
  }

  async function sendConversationMessage(contentOverride?: string, readingContextOverride?: ConversationReadingContext, readingPositionOverride?: ConversationReadingPosition) {
    const content = (contentOverride ?? conversationDraft).trim();
    const images = conversationImages.map(({ data, mimeType }) => ({ data, mimeType }));
    if ((!content && images.length === 0) || conversationRunningRef.current || savingProposal || !bridgeAvailable) {
      return;
    }
    const documentFingerprint = openedDocumentRef.current?.fingerprint;
    if (!documentFingerprint || (readingPositionOverride && readingPositionOverride.documentFingerprint !== documentFingerprint)) return;
    captureReadingStateRef.current?.();
    const readingPosition = readingPositionOverride ?? { documentFingerprint, pageIndex: currentPage - 1, view: reading.current() ?? undefined };
    let currentConversationId: string;
    let readingContext: ConversationReadingContext | undefined;
    try {
      // Capture the reading position before awaiting session restoration.
      const reading = readingContextOverride ? Promise.resolve(readingContextOverride) : readingPositionOverride ? Promise.resolve(undefined) : captureReadingContext(undefined, !window.shuding.readKnowledgePage).catch(failure => { if (failure instanceof Error && failure.name === 'AbortError') throw failure; return undefined; });
      const [preparedReading, snapshot] = await Promise.all([reading, ensureReadingConversation()]);
      currentConversationId = snapshot.conversationId;
      readingContext = preparedReading;
      if (conversationRunningRef.current || conversationIdRef.current !== currentConversationId || openedDocumentRef.current?.fingerprint !== documentFingerprint) return;
    } catch (error) {
      setConversationError(`无法准备提问：${error instanceof Error ? error.message : '未知错误'}`);
      return;
    }
    conversationRunningRef.current = true;
    conversationTurnRef.current += 1;
    localConversationSendsRef.current.add(currentConversationId);
    followConversationRef.current = true;
    setConversationDraft('');
    setConversationImages([]);
    conversationDraftRef.current = '';
    setConversationError(null);
    setConversationNoteStatus(null);
    setAssistantDraft('');
    setToolActivities([]);
    setConversationRunning(true);
    if (readingContext?.kind === 'selection') {
      draftSelectionRef.current = null;
      setDraftSelection(null);
      setSelectionPreview(null);
      setSelectionActionPosition(null);
      window.getSelection()?.removeAllRanges();
    }
    setConversation((current) => current ? {
      ...current,
      messages: [...current.messages, {
        id: `pending-${Date.now()}`,
        role: 'user',
        content,
        createdAt: new Date().toISOString()
      }]
    } : current);
    try {
      await window.shuding.sendConversationMessage({ conversationId: currentConversationId, content: content || '请分析我上传的图片。', readingContext, images, readingPosition });
      if (conversationIdRef.current !== currentConversationId) return;
      // Read this exact session so all conversation kinds retain their captured
      // context, tool results, and completed messages without opening a new chat.
      const snapshot = await window.shuding.resumeConversation({ conversationId: currentConversationId, documentFingerprint });
      if (conversationIdRef.current !== currentConversationId || openedDocumentRef.current?.fingerprint !== documentFingerprint) return;
      activateConversation(snapshot);
      await refreshConversationSessions();
      setAssistantDraft('');
    } catch (error: unknown) {
      const details = error instanceof Error ? error.message : '未知错误';
      if (conversationIdRef.current === currentConversationId && openedDocumentRef.current?.fingerprint === documentFingerprint) {
        try {
          const snapshot = await window.shuding.resumeConversation({ conversationId: currentConversationId, documentFingerprint });
          if (conversationIdRef.current === currentConversationId && openedDocumentRef.current?.fingerprint === documentFingerprint) activateConversation(snapshot);
        } catch { /* The user may have deleted this chat while it was answering. */ }
        if (conversationIdRef.current === currentConversationId) setConversationError(`发送失败：${details}`);
        void refreshConversationSessions();
      }
    } finally {
      localConversationSendsRef.current.delete(currentConversationId);
      if (conversationIdRef.current === currentConversationId) {
        conversationRunningRef.current = false;
        setConversationRunning(false);
      }
    }
  }

  // Voice events are installed once, while this function is recreated with the
  // current conversation. Keep the latest sender available to that listener.
  sendConversationMessageRef.current = sendConversationMessage;

  function stopSpeechRecognition() {
    if (speechStateRef.current !== 'listening') return;
    setSpeechRecognitionState('transcribing');
    audioWorkletRef.current?.port.postMessage('flush');
    window.setTimeout(() => {
      audioSourceRef.current?.disconnect();
      audioWorkletRef.current?.disconnect();
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      void audioContextRef.current?.close();
      void voiceChunkQueueRef.current.then(() => window.shuding.stopVoiceStream()).catch((error: unknown) => {
        speechAutoSendRef.current = false;
        setSpeechRecognitionError(`无法结束实时听写：${error instanceof Error ? error.message : '未知错误'}`);
        setSpeechRecognitionState('idle');
      });
    }, 30);
  }

  function startSpeechRecognition(pushToTalk = false) {
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
        if (pushToTalk && !pushToTalkHeldRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          speechAutoSendRef.current = false;
          return;
        }
        await window.shuding.startVoiceStream();
        const context = new AudioContext();
        await context.audioWorklet.addModule(new URL('../../renderer/audio/pcm-worklet.js', import.meta.url));
        const source = context.createMediaStreamSource(stream);
        const worklet = new AudioWorkletNode(context, 'pcm-capture');
        speechBaseDraftRef.current = conversationDraft;
        speechCommittedRef.current = '';
        voiceChunkQueueRef.current = Promise.resolve();
        worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
          const audio = event.data.slice().buffer as ArrayBuffer;
          voiceChunkQueueRef.current = voiceChunkQueueRef.current
            .then(() => window.shuding.pushVoiceAudio(audio))
            .catch((error: unknown) => setSpeechRecognitionError(`实时音频传输失败：${error instanceof Error ? error.message : '未知错误'}`));
        };
        source.connect(worklet);
        worklet.connect(context.destination);
        mediaStreamRef.current = stream;
        audioContextRef.current = context;
        audioSourceRef.current = source;
        audioWorkletRef.current = worklet;
        setSpeechRecognitionError(null);
        setSpeechRecognitionState('listening');
      } catch (error) {
        setSpeechRecognitionError(`无法开始实时听写：${error instanceof Error ? error.message : '未获得麦克风权限'}`);
        setSpeechRecognitionState('idle');
      }
    })();
  }

  async function startPagePushToTalk() {
    const document = openedDocumentRef.current;
    if (!bridgeAvailable || !document || !pdf || !aiSettings?.hasApiKey) {
      setSpeechRecognitionError('请先打开 PDF 并配置 AI，再使用按住 Y 提问。');
      return;
    }
    if (conversationRunningRef.current || savingProposal) {
      setSpeechRecognitionError('请等待当前回答完成后，再按住 Y 继续提问。');
      return;
    }
    try {
      captureReadingStateRef.current?.();
      const readingPosition: ConversationReadingPosition = { documentFingerprint: document.fingerprint, pageIndex: currentPage - 1, mode: 'voice-page', view: reading.current() ?? undefined };
      const [readingContext] = await Promise.all([captureReadingContext('voice-page', !window.shuding.readKnowledgePage), ensureReadingConversation()]);
      if (openedDocumentRef.current?.fingerprint !== document.fingerprint || conversationRunningRef.current) return;
      if (!readingContext && !window.shuding.readKnowledgePage) throw new Error('当前页没有可读取的文字，请先选择可复制的原文');
      speechReadingContextRef.current = readingContext;
      speechReadingPositionRef.current = readingPosition;
      setAiView('chat');
      setDrawerMode('ai');
      speechAutoSendRef.current = true;
      if (!pushToTalkHeldRef.current) {
        speechAutoSendRef.current = false;
        return;
      }
      startSpeechRecognition(true);
    } catch (error: unknown) {
      speechAutoSendRef.current = false;
      setSpeechRecognitionError(`无法开始当前页语音提问：${error instanceof Error ? error.message : '未知错误'}`);
    }
  }

  useEffect(() => {
    const isEditable = (target: EventTarget | null) => target instanceof HTMLElement && (
      target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.tagName === 'SELECT'
    );
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && event.shiftKey && (event.ctrlKey || event.metaKey) && !isEditable(event.target) && openedDocument) {
        event.preventDefault();
        void changeFocus(!focus.enabled);
        return;
      }
      // Ctrl+Shift+F: 截图当前选区为浮动窗口
      if (event.ctrlKey && event.shiftKey && event.key === 'F' && !isEditable(event.target)) {
        event.preventDefault();
        if (draftSelection) {
          void captureSelectionAsFloatingWindow();
        } else {
          startScreenshotSelectionMode();
        }
        return;
      }

      // Ctrl+Shift+P: 固定当前页为参考页
      if (event.ctrlKey && event.shiftKey && event.key === 'P' && !isEditable(event.target)) {
        event.preventDefault();
        togglePdfSplitMode();
        return;
      }

      // Escape: 退出截图选择模式
      if (event.key === 'Escape' && screenshotSelectionMode) {
        event.preventDefault();
        screenshotSelectionRef.current = null;
        setScreenshotSelectionMode(false);
        setScreenshotSelection(null);
        return;
      }

      // Y 按住语音提问
      if (event.code !== 'KeyY' || event.repeat || isEditable(event.target) || pushToTalkHeldRef.current) return;
      pushToTalkHeldRef.current = true;
      event.preventDefault();
      void startPagePushToTalk();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'KeyY' || !pushToTalkHeldRef.current) return;
      pushToTalkHeldRef.current = false;
      event.preventDefault();
      stopSpeechRecognition();
    };
    const onBlur = () => {
      if (!pushToTalkHeldRef.current) return;
      pushToTalkHeldRef.current = false;
      stopSpeechRecognition();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [aiSettings?.hasApiKey, bridgeAvailable, currentPage, pdf, draftSelection, screenshotSelectionMode, focus.enabled, focus.busy, openedDocument?.fingerprint]);

  function toggleSpeechRecognition() {
    if (speechRecognitionState === 'idle') {
      startSpeechRecognition();
      return;
    }
    stopSpeechRecognition();
  }

  async function saveAnswerAsNote(body: string, proposalId?: string) {
    const snapshot = conversationRef.current;
    const source = snapshot?.contextAnchors.find((anchor) => anchor.id === snapshot.activeContextAnchorId) ?? snapshot?.contextAnchors.at(-1);
    if (!snapshot || !source || !bridgeAvailable || conversationRunningRef.current || savingProposal) return;
    const documentFingerprint = openedDocumentRef.current?.fingerprint;
    if (documentFingerprint !== source.documentFingerprint) return;
    setSavingProposal(true);
    setConversationError(null);
    setConversationNoteStatus(null);
    try {
      let draft: AnchorDraft | undefined = source.selectedSentence ? undefined : anchors.find((anchor) => anchor.documentId === documentFingerprint && anchor.pageIndex === source.pageIndex && normalizeQuote(anchor.quote) === source.normalizedQuote);
      if (!draft) {
        navigateToContextAnchor(source);
        for (let attempt = 0; attempt < 12; attempt++) {
          if (openedDocumentRef.current?.fingerprint !== documentFingerprint || conversationIdRef.current !== snapshot.conversationId) return;
          const pageFrame = pageSurfaceRef.current?.querySelector<HTMLElement>(`[data-page-index="${source.pageIndex}"]`);
          const geometry = pageFrame ? resolveQuoteHighlight(pageFrame, source) : null;
          if (geometry) {
            draft = geometry;
            break;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 250));
        }
      }
      if (!draft) throw new Error('暂时无法定位原文，请稍后重试');
      if (openedDocumentRef.current?.fingerprint !== documentFingerprint || conversationIdRef.current !== snapshot.conversationId) return;
      const result = await window.shuding.saveConversationNote({ conversationId: snapshot.conversationId, contextAnchorId: source.id, highlight: draft, body, proposalId });
      if (openedDocumentRef.current?.fingerprint !== documentFingerprint) return;
      setAnchors((current) => current.some((anchor) => anchor.id === result.anchor.id) ? current : [...current, result.anchor]);
      if (result.note) setNotesByAnchorId((current) => ({ ...current, [result.note!.anchorId]: [...(current[result.note!.anchorId] ?? []), result.note!] }));
      if (proposalId && conversationIdRef.current === snapshot.conversationId) {
        setConversation((current) => current ? { ...current, pendingProposal: null } : current);
        setPendingProposal(null);
        setEphemeralSummary('');
      }
      if (conversationIdRef.current === snapshot.conversationId) setConversationNoteStatus(`已保存为第 ${source.pageIndex + 1} 页的笔记`);
    } catch (error: unknown) {
      const details = error instanceof Error ? error.message : '未知错误';
      setConversationError(`笔记保存失败：${details}`);
    } finally {
      setSavingProposal(false);
    }
  }

  async function acceptProposal() {
    if (pendingProposal) await saveAnswerAsNote(ephemeralSummary.trim() || pendingProposal.body, pendingProposal.id);
  }

  async function discardProposal() {
    if (!pendingProposal || !bridgeAvailable) {
      return;
    }

    try {
      await window.shuding.discardNoteProposal(pendingProposal.id);
      setConversation((current) => current ? { ...current, pendingProposal: null } : current);
      setPendingProposal(null);
      setEphemeralSummary('');
    } catch (error: unknown) {
      const details = error instanceof Error ? error.message : '未知错误';
      setConversationError(`丢弃建议失败：${details}`);
    }
  }

  async function deleteConversationSession(conversationId: string) {
    if (!bridgeAvailable) {
      return;
    }
    const documentFingerprint = openedDocumentRef.current?.fingerprint;
    if (!await requestConfirmation({ title: '删除这条 AI 对话？', message: '已保存的高亮和笔记会保留，但对话记录无法恢复。', confirmLabel: '删除对话' })) {
      return;
    }
    if (openedDocumentRef.current?.fingerprint !== documentFingerprint) return;
    const request = ++conversationRequestRef.current;
    try {
      await window.shuding.deleteConversationSession(conversationId);
      if (request === conversationRequestRef.current && conversationIdRef.current === conversationId && openedDocumentRef.current?.fingerprint === documentFingerprint) {
        clearEphemeralConversationLocal();
        const clearedRequest = conversationRequestRef.current;
        const recent = await window.shuding.listConversationSessions({ documentFingerprint: documentFingerprint! });
        if (clearedRequest === conversationRequestRef.current && openedDocumentRef.current?.fingerprint === documentFingerprint && recent[0]) await openConversationSession(recent[0]);
      }
      conversationDraftsRef.current.delete(conversationId);
      await refreshConversationSessions();
    } catch (error: unknown) {
      const details = error instanceof Error ? error.message : '未知错误';
      setConversationError(`删除对话失败：${details}`);
    }
  }

  async function deleteNoteForAnchor(noteId: string, anchorId: string) {
    if (!bridgeAvailable) {
      return;
    }
    if (!await requestConfirmation({ title: '删除这条笔记？', message: '删除后无法恢复。', confirmLabel: '删除笔记' })) {
      return;
    }
    try {
      await window.shuding.deleteNote(noteId);
      setNotesByAnchorId((current) => ({
        ...current,
        [anchorId]: (current[anchorId] ?? []).filter((note) => note.id !== noteId)
      }));
    } catch (error: unknown) {
      const details = error instanceof Error ? error.message : '未知错误';
      setNoteSaveError(`删除笔记失败：${details}`);
    }
  }

  function addFloatingScreenshot(imageDataUrl: string) {
    const index = screenshotPositionIndexRef.current++;
    screenshotZIndexRef.current += 1;
    const id = `screenshot-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    setFloatingScreenshots((current) => [...current, {
      id,
      imageDataUrl,
      position: {
        x: Math.max(16, window.innerWidth - 440 - (index % 8) * 28),
        y: 56 + (index % 8) * 28
      },
      zIndex: screenshotZIndexRef.current
    }]);
  }

  function focusFloatingScreenshot(id: string) {
    screenshotZIndexRef.current += 1;
    const zIndex = screenshotZIndexRef.current;
    setFloatingScreenshots((current) => current.map((screenshot) => screenshot.id === id ? { ...screenshot, zIndex } : screenshot));
  }

  function removeFloatingScreenshot(id: string) {
    setFloatingScreenshots((current) => current.filter((screenshot) => screenshot.id !== id));
  }

  function createScreenshotImage(pageIndex: number, rect: NormalizedRect, pane: ScreenshotSelection['pane'] = pinnedPageIndex !== null ? 'main' : 'single') {
    const paneSelector = pane === 'pinned' ? '.pinned-pane' : pane === 'main' ? '.main-pane' : '.page-flow';
    const frame = pageSurfaceRef.current?.querySelector<HTMLElement>(`${paneSelector} [data-page-index="${pageIndex}"]`);
    const sourceCanvas = frame?.querySelector<HTMLCanvasElement>('.page-canvas');
    if (!sourceCanvas || sourceCanvas.width === 0 || sourceCanvas.height === 0) return null;

    const sourceX = Math.max(0, rect.x) * sourceCanvas.width;
    const sourceY = Math.max(0, rect.y) * sourceCanvas.height;
    const sourceWidth = Math.min(1 - Math.max(0, rect.x), rect.width) * sourceCanvas.width;
    const sourceHeight = Math.min(1 - Math.max(0, rect.y), rect.height) * sourceCanvas.height;
    if (sourceWidth <= 0 || sourceHeight <= 0) return null;

    const croppedCanvas = document.createElement('canvas');
    const croppedContext = croppedCanvas.getContext('2d');
    if (!croppedContext) return null;
    croppedCanvas.width = Math.max(1, Math.ceil(sourceWidth));
    croppedCanvas.height = Math.max(1, Math.ceil(sourceHeight));
    croppedContext.drawImage(sourceCanvas, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, croppedCanvas.width, croppedCanvas.height);
    const imageDataUrl = croppedCanvas.toDataURL('image/png');
    croppedCanvas.width = 0;
    croppedCanvas.height = 0;
    return imageDataUrl;
  }

  async function captureSelectionAsFloatingWindow() {
    if (!pdf || !draftSelection) return;
    try {
      const imageDataUrl = createScreenshotImage(draftSelection.pageIndex, draftSelection.normalizedRect);
      if (imageDataUrl) addFloatingScreenshot(imageDataUrl);
      setDraftSelection(null);
      setSelectionPreview(null);
      setSelectionActionPosition(null);
      window.getSelection()?.removeAllRanges();
    } catch (error) {
      console.error('截图失败：', error);
      setSelectionActionError('截图失败，请重试。');
    }
  }

  function startScreenshotSelectionMode() {
    const next = !screenshotSelectionMode;
    screenshotSelectionRef.current = null;
    setScreenshotSelection(null);
    setScreenshotSelectionMode(next);
  }

  async function captureScreenshotFromSelection(selection: ScreenshotSelection) {
    const pageSurface = pageSurfaceRef.current;
    const paneSelector = selection.pane === 'pinned' ? '.pinned-pane' : selection.pane === 'main' ? '.main-pane' : '.page-flow';
    const frame = pageSurface?.querySelector<HTMLElement>(`${paneSelector} [data-page-index="${selection.pageIndex}"]`);
    if (!frame) return;

    const bounds = frame.getBoundingClientRect();
    const left = Math.max(Math.min(selection.startX, selection.endX), bounds.left);
    const right = Math.min(Math.max(selection.startX, selection.endX), bounds.right);
    const top = Math.max(Math.min(selection.startY, selection.endY), bounds.top);
    const bottom = Math.min(Math.max(selection.startY, selection.endY), bounds.bottom);
    if (right - left < 2 || bottom - top < 2) return;

    const imageDataUrl = createScreenshotImage(selection.pageIndex, {
      x: (left - bounds.left) / bounds.width,
      y: (top - bounds.top) / bounds.height,
      width: (right - left) / bounds.width,
      height: (bottom - top) / bounds.height
    }, selection.pane);
    if (imageDataUrl) addFloatingScreenshot(imageDataUrl);
  }

  useEffect(() => {
    if (!screenshotSelectionMode) return;

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      const frame = event.target.closest<HTMLElement>('[data-page-index]');
      if (!frame || !pageSurfaceRef.current?.contains(frame)) return;
      const pageIndex = Number(frame.dataset.pageIndex);
      if (!Number.isInteger(pageIndex)) return;
      const pane: ScreenshotSelection['pane'] = frame.closest('.pinned-pane') ? 'pinned' : frame.closest('.main-pane') ? 'main' : 'single';
      event.preventDefault();
      const selection = { pageIndex, pane, startX: event.clientX, startY: event.clientY, endX: event.clientX, endY: event.clientY };
      screenshotSelectionRef.current = selection;
      setScreenshotSelection(selection);
    };

    const onMouseMove = (event: MouseEvent) => {
      const current = screenshotSelectionRef.current;
      if (!current) return;
      const selection = { ...current, endX: event.clientX, endY: event.clientY };
      screenshotSelectionRef.current = selection;
      setScreenshotSelection(selection);
    };

    const onMouseUp = (event: MouseEvent) => {
      const current = screenshotSelectionRef.current;
      if (!current) return;
      const selection = { ...current, endX: event.clientX, endY: event.clientY };
      screenshotSelectionRef.current = null;
      setScreenshotSelection(selection);
      setScreenshotSelectionMode(false);
      if (Math.abs(selection.endX - selection.startX) > 12 && Math.abs(selection.endY - selection.startY) > 12) {
        void captureScreenshotFromSelection(selection).catch((error: unknown) => {
          console.error('框选截图失败：', error);
          setSelectionActionError('截图失败，请重试。');
        });
      } else {
        setScreenshotSelection(null);
      }
    };

    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
  }, [pdf, scale, screenshotSelectionMode]);

  function renderPdfPage(pageIndex: number, scrollRootRef: RefObject<HTMLElement | null>, renderPriority: number | undefined) {
    return (
      <PdfPage
        key={pageIndex}
        pdf={pdf!}
        ocrPage={pdfText.pages[pageIndex]}
        pageIndex={pageIndex}
        scale={scale}
        outputScale={outputScale}
        dimensions={pageDimensions.get(pageIndex)}
        renderPriority={renderPriority}
        scrollRootRef={scrollRootRef}
        anchors={anchors.filter((anchor) => anchor.pageIndex === pageIndex)}
        notesByAnchorId={notesByAnchorId}
        activeAnchorId={activeAnchor?.id ?? null}
        hoveredAnchorId={hoveredAnchorId}
        draftRects={selectionPreview?.pageIndex === pageIndex
          ? selectionPreview.rects
          : draftSelection?.pageIndex === pageIndex
            ? draftSelection.normalizedRects
            : []}
        onViewportChange={onViewportChange}
      />
    );
  }

  useWorkspaceCommands({
    openDocument, openRecentDocument, recentDocuments,
    focus: changeFocus, focusEnabled: focus.enabled,
    openAI: openDocumentConversation, toggleSplit: togglePdfSplitMode,
    jump: page => jumpToPage(String(page)), screenshot: startScreenshotSelectionMode,
    recognize: () => pdfText.recognize(currentPage - 1, true),
    zoom: direction => setScale(value => nextZoom(value, direction)),
    context: { bookId: openedDocument?.fingerprint, sessionId: openedDocument?.id, kind: openedDocument?.kind, pageIndex: currentPage - 1, pageCount, hasSelection: !!draftSelection, focusMode: focus.enabled }
  });
  useReaderBridge({ document: openedDocument, pdf, currentPage, pageCount, epubLocation, epubReaderRef, surfaceRef: pageSurfaceRef, ready: openedDocument?.kind === 'epub' ? !!epubLocation : positionReady === openedDocument?.fingerprint, texts: pdfText.texts, navigate: page => jumpToPage(String(page + 1)) });

  return (
    <div
      className={`shell${drawerMode ? ' drawer-open' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}${compactWindow ? ' is-compact' : ''}${focus.enabled ? ' focus-mode' : ''}`}
      style={drawerMode ? ({ '--drawer-width': `${drawerWidth}px` } as React.CSSProperties) : undefined}
    >
      <LibrarySidebar
        collapsed={sidebarCollapsed}
        loading={loadingDocument}
        documents={recentDocuments}
        activeFingerprint={openedDocument?.fingerprint}
        settingsOpen={settingsOpen}
        settingsButtonRef={settingsTriggerRef}
        onOpen={() => void openDocument()}
        onRecent={(id) => void openRecentDocument(id)}
        onSettings={() => { setSettingsTab('appearance'); setSettingsOpen(true); }}
        formatOpenedAt={formatRecentOpenedAt}
      />
      {!focus.enabled && compactWindow && !sidebarCollapsed ? <button className="library-scrim" type="button" aria-label="关闭书库" onClick={() => setSidebarCollapsed(true)} /> : null}

      <main className="reader">
        {focus.enabled ? <nav className="focus-bar" aria-label="专注阅读工具">
          <ToolbarButton icon="unfocus" label="退出专注模式" className="focus-exit" disabled={focus.busy} onClick={() => void changeFocus(false)} />
          <span className="focus-divider" aria-hidden="true" />
          <button type="button" aria-label="上一页" onClick={() => pdf ? jumpToPage(String(currentPage - 1)) : void epubReaderRef.current?.previous()} disabled={!!pdf && currentPage <= 1}><Icon name="left" size={16} /></button>
          <span className="focus-location">{pdf ? `${currentPage} / ${pageCount}` : `第 ${(epubLocation?.spineIndex ?? 0) + 1} 章`}</span>
          <button type="button" aria-label="下一页" onClick={() => pdf ? jumpToPage(String(currentPage + 1)) : void epubReaderRef.current?.next()} disabled={!!pdf && currentPage >= pageCount}><Icon name="right" size={16} /></button>
          <span className="focus-divider" aria-hidden="true" />
          <ToolbarButton icon="link" label="阅读索引" expanded={drawerMode === 'reading-index'} onClick={() => toggleDrawer('reading-index')} />
          <ToolbarButton icon="note" label="笔记" expanded={drawerMode === 'note'} onClick={() => toggleDrawer('note')} />
          <ToolbarButton icon="assistant" label="问 AI" expanded={drawerMode === 'ai'} onClick={toggleDocumentConversation} />
        </nav> : null}
        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="sidebar-toggle" onClick={() => setSidebarCollapsed((collapsed) => !collapsed)} aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'} aria-expanded={!sidebarCollapsed} title="书库"><Icon name="sidebar" /></button>
            {navigationHistoryRef.current.length > 0 ? <ToolbarButton icon="back" label="返回上一个阅读位置" onClick={restorePreviousReadingPosition} /> : null}
            {openedDocument ? <span className="doc-title" title={openedDocument.name}>{openedDocument.name.replace(/\.(pdf|epub)$/i, '')}</span> : null}
            {openedDocument ? <ToolbarButton icon="link" label="阅读索引" expanded={drawerMode === 'reading-index'} controls="contextual-drawer" onClick={() => toggleDrawer('reading-index')} /> : null}
          </div>
          {openedDocument ? <div className="topbar-actions">
            {pdf ? (
              <div className="page-navigation" aria-label="页码导航">
                <button type="button" aria-label="上一页" title="上一页" onClick={() => jumpToPage(String(currentPage - 1))} disabled={currentPage <= 1}><Icon name="left" size={15} /></button>
                <input aria-label="当前页码" value={pageInput} onChange={(event) => setPageInput(event.target.value)} onBlur={() => jumpToPage(pageInput)} onKeyDown={(event) => { if (event.key === 'Enter') jumpToPage(pageInput); }} inputMode="numeric" />
                <span>/ {pageCount}</span>
                <button type="button" aria-label="下一页" title="下一页" onClick={() => jumpToPage(String(currentPage + 1))} disabled={currentPage >= pageCount}><Icon name="right" size={15} /></button>
              </div>
            ) : openedDocument.kind === 'epub' ? (
              <div className="page-navigation" aria-label="章节导航">
                <button type="button" aria-label="上一视图" title="上一视图" onClick={() => void epubReaderRef.current?.previous()}><Icon name="left" size={15} /></button>
                <span className="document-location-label">第 {(epubLocation?.spineIndex ?? 0) + 1} 章</span>
                <button type="button" aria-label="下一视图" title="下一视图" onClick={() => void epubReaderRef.current?.next()}><Icon name="right" size={15} /></button>
              </div>
            ) : null}
            <div className="zoom-controls" aria-label="缩放控制">
              <button type="button" aria-label="缩小" title="缩小" onClick={() => setScale((value) => nextZoom(value, -1))} disabled={scale <= MIN_SCALE}><Icon name="minus" size={14} /></button>
              <select aria-label="缩放与适应" value="current" onChange={(event) => {
                if (event.target.value === 'width' || event.target.value === 'page') fitPdfPage(event.target.value);
                else setScale(Number(event.target.value));
              }}>
                <option value="current" hidden>{Math.round(scale * 100)}%</option>
                {pdf ? <><option value="width">适应宽度</option><option value="page">适应整页</option></> : null}
                {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((value) => <option key={value} value={value}>{value * 100}%</option>)}
              </select>
              <button type="button" aria-label="放大" title="放大" onClick={() => setScale((value) => nextZoom(value, 1))} disabled={scale >= MAX_SCALE}><Icon name="plus" size={14} /></button>
            </div>
            <div className="reader-tools" aria-label="页面工具">
              {pdf ? <>
              <ToolbarButton icon="split" label={pinnedPageIndex !== null ? '退出分屏' : '分屏'} active={pinnedPageIndex !== null} onClick={togglePdfSplitMode}><span className="reader-tool-label">{pinnedPageIndex !== null ? '退出分屏' : '分屏'}</span></ToolbarButton>
              <ToolbarButton icon="crop" label={screenshotSelectionMode ? '取消截图' : '截图'} active={screenshotSelectionMode} onClick={startScreenshotSelectionMode}><span className="reader-tool-label">{screenshotSelectionMode ? '取消截图' : '截图'}</span></ToolbarButton>
              <ToolbarButton icon="scan" label={pdfText.texts[currentPage - 1]?.source === 'ocr' ? '重新识别本页文字' : '识别本页文字'} disabled={!!pdfText.activity || pdfText.texts[currentPage - 1]?.source === 'native'} onClick={() => void pdfText.recognize(currentPage - 1, true).catch(() => {})} />
              </> : null}
              <ToolbarButton icon="focus" label="专注模式" className="focus-enter" disabled={focus.busy || loadingDocument} onClick={() => void changeFocus(true)} />
            </div>
            <div className="drawer-controls" aria-label="阅读工具">
              <ToolbarButton icon="highlight" label="标注" expanded={drawerMode === 'annotations'} controls="contextual-drawer" onClick={() => toggleDrawer('annotations')}>标注</ToolbarButton>
              <ToolbarButton icon="note" label="笔记" expanded={drawerMode === 'note'} controls="contextual-drawer" onClick={() => toggleDrawer('note')}>笔记</ToolbarButton>
              <ToolbarButton icon="assistant" label="问 AI" expanded={drawerMode === 'ai'} controls="contextual-drawer" onClick={toggleDocumentConversation}>问 AI</ToolbarButton>
            </div>
          </div> : null}
        </header>
        <div className="reader-status-stack">
          {openedDocument && typeof window.shuding?.getKnowledgeStatus === 'function' ? <BookKnowledgeStatus key={openedDocument.fingerprint} bookId={openedDocument.fingerprint} pageCount={pageCount} kind={openedDocument.kind} /> : null}
          {reading.error ? <div className="reader-status is-error" role="alert"><span>{reading.error}</span><button type="button" onClick={() => reading.retry()}>重试</button></div> : null}
          {recentDocumentsError ? <div className="document-open-error" role="alert"><span>{recentDocumentsError}</span><button type="button" onClick={() => void openDocument()}>重新选择</button><button type="button" aria-label="关闭打开错误" onClick={() => setRecentDocumentsError(null)}><Icon name="close" size={14} /></button></div> : null}
          {focus.error ? <div className="reader-status is-error" role="alert"><span>{focus.error}</span><button type="button" onClick={() => void changeFocus(!focus.enabled)}>重试</button><button type="button" aria-label="关闭全屏错误" onClick={focus.clearError}><Icon name="close" size={14} /></button></div> : null}
          {pdf && (pdfText.activity || pdfText.error || pdfText.notice || pdfText.texts[currentPage - 1]?.source === 'empty' || pdfText.texts[currentPage - 1]?.source === 'ocr') ? (
            <div className={`reader-status ocr-status${pdfText.error ? ' is-error' : ''}`} role={pdfText.error ? 'alert' : 'status'} aria-live="polite">
              <Icon name="scan" size={16} />
              {pdfText.activity ? <>
                <span>{`第 ${pdfText.activity.pageIndex + 1} 页 · ${pdfText.activity.phase === 'rendering' ? '准备书页' : pdfText.activity.phase === 'queued' ? '等待识别' : pdfText.activity.phase === 'preparing' ? '准备识别资源（首次需下载）' : '识别文字'}`}</span>
                {pdfText.activity.phase === 'recognizing' ? <progress aria-label="文字识别进度" max={1} value={pdfText.activity.progress} /> : <progress aria-label="准备文字识别" />}
                <button type="button" onClick={buildingBookIndex ? cancelBookIndex : pdfText.cancel}>取消</button>
              </> : pdfText.error ? <>
                <span>{pdfText.error}</span><button type="button" onClick={() => void pdfText.retry().catch(() => {})}>重试</button><button type="button" aria-label="关闭识别错误" onClick={pdfText.clearError}><Icon name="close" size={14} /></button>
              </> : <>
                <span title={pdfText.texts[currentPage - 1]?.source === 'ocr' ? 'OCR 文字可选取、标注和提问；公式与复杂版式请对照原页核验' : '在本机识别中英文，首次使用需下载语言资源；不会上传书页图像'}>{pdfText.notice ?? (pdfText.texts[currentPage - 1]?.source === 'ocr' ? (pdfText.texts[currentPage - 1]?.text.trim() ? '已识别文字' : '本页未识别到文字') : '本页为扫描页')}</span>
                <button type="button" onClick={() => void pdfText.recognize(currentPage - 1, true).catch(() => {})}>{pdfText.texts[currentPage - 1]?.source === 'ocr' ? '重新识别' : '识别文字'}</button>
                {pdfText.notice ? <button type="button" aria-label="关闭识别提示" onClick={pdfText.clearError}><Icon name="close" size={14} /></button> : null}
              </>}
            </div>
          ) : null}
        </div>

        {readingNavigation ? <ReadingNavigationNotice result={readingNavigation} onOpen={target => { indexNavigation.navigate(target); setReadingNavigation(null); }} onIndexes={() => setDrawerMode('reading-index')} onClose={() => setReadingNavigation(null)} /> : null}
        {indexNavigation.error ? <div className="reading-navigation-notice" role="alert">{indexNavigation.error}<button type="button" onClick={indexNavigation.clearError}>关闭</button></div> : null}
        <AnimatePresence initial={false}>
        {navigationNotice ? (
          <motion.div className="navigation-notice" role="status" aria-live="polite" initial={readingMotion.enter} animate={{ opacity: 1, y: 0, scale: 1 }} exit={readingMotion.exit} transition={readingMotion.transition}>
            <span>已跳转到第 {navigationNotice.page} 页</span>
            {navigationNotice.reason ? <small>{navigationNotice.reason}</small> : null}
          </motion.div>
        ) : null}
        </AnimatePresence>

        <section className={`page-surface${pinnedPageIndex !== null ? ' split-view' : ''}${screenshotSelectionMode ? ' screenshot-selecting' : ''}`} ref={pageSurfaceRef} aria-busy={loadingDocument || undefined}>
          {screenshotSelectionMode && (
            <div className="screenshot-selection-overlay">
              <div className="screenshot-hint">
                框选截图 · Esc 取消
              </div>
              {screenshotSelection && (
                <div
                  className="screenshot-selection-box"
                  style={{
                    left: `${Math.min(screenshotSelection.startX, screenshotSelection.endX) - (pageSurfaceRef.current?.getBoundingClientRect().left ?? 0)}px`,
                    top: `${Math.min(screenshotSelection.startY, screenshotSelection.endY) - (pageSurfaceRef.current?.getBoundingClientRect().top ?? 0)}px`,
                    width: `${Math.abs(screenshotSelection.endX - screenshotSelection.startX)}px`,
                    height: `${Math.abs(screenshotSelection.endY - screenshotSelection.startY)}px`
                  }}
                />
              )}
            </div>
          )}
          {!pdf && openedDocument?.kind !== 'epub' ? (
            <div className="page-placeholder">
              <EmptyState icon="book" className="library-empty-state">
                <button className="primary empty-open-button" type="button" onClick={() => void openDocument()} disabled={loadingDocument}><Icon name="open" />{loadingDocument ? '打开中…' : '打开书籍'}</button>
                <span className="supported-formats">PDF / EPUB</span>
              </EmptyState>
            </div>
          ) : openedDocument?.kind === 'epub' ? (
            reading.loaded ? <EpubReader ref={epubReaderRef} data={openedDocument.data} scale={scale} initialLocation={reading.initial?.location?.kind === 'epub' ? reading.initial.location : undefined} onMetadata={updateEpubMetadata} onLocationChange={updateEpubLocation} /> : <div className="page-placeholder" role="status" aria-label="正在恢复阅读位置"><Icon name="book" /></div>
          ) : pdf ? (
            pinnedPageIndex !== null ? (
              <PdfSplitView
                ref={pdfSplitViewRef}
                pdf={pdf}
                scale={scale}
                outputScale={outputScale}
                pageDimensions={pageDimensions}
                pageRenderPriorities={pageRenderPriorities}
                pinnedPageIndex={pinnedPageIndex}
                onMainPageChange={onSplitMainPageChange}
                onPinnedPageChange={setPinnedPageIndex}
                renderPage={({ pageIndex, scrollRootRef, renderPriority }) => renderPdfPage(pageIndex, scrollRootRef, renderPriority)}
                anchors={anchors}
                notesByAnchorId={notesByAnchorId}
                activeAnchorId={activeAnchor?.id ?? null}
                hoveredAnchorId={hoveredAnchorId}
                draftRects={[]}
                onViewportChange={onViewportChange}
              />
            ) : (
            <div className="page-flow">
              {Array.from({ length: pageCount }, (_, pageIndex) => (
                <PdfPage
                  key={pageIndex}
                  pdf={pdf}
                  ocrPage={pdfText.pages[pageIndex]}
                  pageIndex={pageIndex}
                  scale={scale}
                  outputScale={outputScale}
                  dimensions={pageDimensions.get(pageIndex)}
                  renderPriority={pageRenderPriorities.get(pageIndex)}
                  scrollRootRef={pageSurfaceRef}
                  anchors={anchors.filter((anchor) => anchor.pageIndex === pageIndex)}
                  notesByAnchorId={notesByAnchorId}
                  activeAnchorId={activeAnchor?.id ?? null}
                  hoveredAnchorId={hoveredAnchorId}
                  draftRects={selectionPreview?.pageIndex === pageIndex
                    ? selectionPreview.rects
                    : draftSelection?.pageIndex === pageIndex
                      ? draftSelection.normalizedRects
                      : []}
                  onViewportChange={onViewportChange}
                />
              ))}
            </div>
            )
          ) : null}
        </section>
        <ExtensionSlot slot="reader.footer" />
      </main>

      <AnimatePresence initial={false}>
      {drawerMode ? <motion.button key="drawer-scrim" className="drawer-scrim" type="button" aria-label="关闭工作面板" onClick={() => setDrawerMode(null)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, pointerEvents: 'none' }} transition={readingMotion.drawerTransition} /> : null}
      {drawerMode ? (
      <motion.aside key="drawer" className="drawer" id="contextual-drawer" data-resizing={isResizingDrawer || undefined} aria-label={workbenchState.panels.find(panel => panel.id === drawerMode)?.title ?? ''} initial={readingMotion.reducedMotion ? { opacity: 1 } : { opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0, pointerEvents: 'auto' }} exit={{ opacity: 0, x: readingMotion.reducedMotion ? 0 : 24, pointerEvents: 'none' }} transition={readingMotion.drawerTransition}>
        <div
          className="drawer-resize-handle"
          role="separator"
          aria-label="调整面板宽度"
          onPointerDown={startDrawerResize}
          onPointerMove={moveDrawerResize}
          onPointerUp={endDrawerResize}
          onPointerCancel={endDrawerResize}
          onLostPointerCapture={endDrawerResize}
        />
        <div className="drawer-header">
          <h2>{workbenchState.panels.find(panel => panel.id === drawerMode)?.title ?? ''}</h2>
          <button type="button" className="drawer-close" onClick={() => setDrawerMode(null)} aria-label="关闭侧栏" title="关闭侧栏"><Icon name="close" size={17} /></button>
        </div>
        <ExtensionPanel id={drawerMode} />
        {!bridgeAvailable ? <div className="bridge-error">桌面桥接未加载，笔记无法保存。请完全重启应用。</div> : null}
        {drawerMode === 'reading-index' ? <ReadingIndexPanel entries={readingIndexes.entries} error={readingIndexes.error} onOpen={entry => { indexNavigation.navigate(entry); setReadingNavigation(null); }} onRemove={id => void readingIndexes.remove(id)} /> : null}
        {drawerMode === 'annotations' ? (
          <section className="drawer-section annotation-panel">
          <div className="annotation-panel-heading">
            <span>{anchors.length} 条高亮</span>
            {activeAnchor ? <span>当前：第 {activeAnchor.pageIndex + 1} 页</span> : null}
          </div>
          <div className="annotation-list">
          {anchors.map((anchor) => {
              const anchorNotes = notesForAnchor(anchor.id);
              return (
                <div className="annotation-group" key={anchor.id}>
                  <div className="annotation-heading">
                    <button
                      className={`annotation-item${anchor.id === activeAnchor?.id ? ' active' : ''}`}
                      type="button"
                      onClick={() => activateAnchor(anchor)}
                    >
                      <span className="annotation-page">{anchor.pageIndex + 1}</span>
                      <span className="annotation-copy">
                        <span className="annotation-quote">{normalizeQuote(anchor.quote)}</span>
                        <small>{anchorNotes.length > 0 ? `${anchorNotes.length} 条笔记` : null}</small>
                      </span>
                    </button>
                    <button className="delete-anchor" type="button" onClick={() => void deleteCurrentAnchor(anchor)} aria-label="删除标注">
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                  {anchorNotes.slice(-2).map((note) => (
                    <div className="annotation-note-row" key={note.id}>
                      <button
                        className={`annotation-note${anchor.id === activeAnchor?.id && note.body === noteBody ? ' active' : ''}`}
                        type="button"
                        onClick={() => { activateAnchor(anchor, true, note); setDrawerMode('note'); }}
                      >
                        {note.body}
                      </button>
                      <button
                        className="note-delete"
                        type="button"
                        aria-label="删除这条笔记"
                        onClick={() => void deleteNoteForAnchor(note.id, anchor.id)}
                      >
                        <Icon name="close" size={13} />
                      </button>
                    </div>
                  ))}
                  {anchorNotes.length > 2 ? <p className="annotation-more-notes">还有 {anchorNotes.length - 2} 条笔记</p> : null}
                </div>
              );
            })}
            {openedDocument && anchors.length === 0 ? <EmptyState icon="highlight" title="暂无标注" /> : null}
          </div>
          </section>
        ) : null}

        {drawerMode === 'note' ? (
          <>
          {(activeAnchor || draftSelection) ? (
            <section className="quote-context">
              <div className="quote-context-heading">
                <p className="quote-context-label">{activeAnchor ? '原文' : '选中文字'}</p>
                {activeAnchor ? <span className="anchor-meta">第 {activeAnchor.pageIndex + 1} 页</span> : draftSelection ? <span className="anchor-meta">临时选区</span> : null}
              </div>
              <p className="quote-context-preview">{summary}</p>
            </section>
          ) : null}
          <section className="drawer-section note-panel">
            <div className="note-panel-scroll">
              {noteEditorOpen ? (
                <div className="note-editor">
                  <textarea autoFocus value={noteBody} onChange={(event) => setNoteBody(event.target.value)} placeholder="写下你的想法…" aria-label="笔记内容" />
                  <div className="note-editor-actions">
                    <button type="button" onClick={() => { setNoteEditorOpen(false); setNoteBody(activeAnchor ? notesForAnchor(activeAnchor.id).at(-1)?.body ?? '' : ''); }}>取消</button>
                    <button className="primary" type="button" onClick={() => void saveCurrentNote()} disabled={(!activeAnchor && !draftSelection) || !noteBody.trim() || saving || conversationRunning}>
                      {saving ? '保存中' : '保存笔记'}
                    </button>
                  </div>
                  {noteSaveError ? <p className="note-status error">{noteSaveError}</p> : null}
                </div>
              ) : null}
              {!noteEditorOpen || visibleNotes.length > 0 ? <div className="note-list-heading">
                <span>{activeAnchor || draftSelection ? '当前原文' : '本书'} · {visibleNotes.length} 条</span>
                {(activeAnchor || draftSelection) && !noteEditorOpen ? <button className="text-button" type="button" onClick={() => {
                  setActiveAnchor(null);
                  draftSelectionRef.current = null;
                  setDraftSelection(null);
                  setSelectionPreview(null);
                  setSelectionActionPosition(null);
                  setNoteBody('');
                  setNoteSaved(false);
                  window.getSelection()?.removeAllRanges();
                }}>全部笔记</button> : null}
              </div> : null}
              {visibleNotes.length > 0 ? (
                <div className="note-card-list">
                  {visibleNotes.map(({ note, anchor }) => (
                    <article className="note-card" key={note.id}>
                      <div className="note-card-header">
                        <button className="note-source" type="button" onClick={() => activateAnchor(anchor)} aria-label={`查看第 ${anchor.pageIndex + 1} 页原文`}>第 {anchor.pageIndex + 1} 页 <Icon name="right" size={12} /></button>
                        <time dateTime={note.updatedAt}>{formatSessionTime(note.updatedAt)}</time>
                        <button className="note-card-delete" type="button" aria-label="删除这条笔记" title="删除这条笔记" onClick={() => void deleteNoteForAnchor(note.id, anchor.id)}><Icon name="trash" size={14} /></button>
                      </div>
                      {!activeAnchor ? <blockquote className="note-source-quote">{normalizeQuote(anchor.quote)}</blockquote> : null}
                      <p>{note.body}</p>
                    </article>
                  ))}
                </div>
              ) : !noteEditorOpen ? (
                <EmptyState icon="note" title="暂无笔记" className="note-empty-state">
                  {!activeAnchor && !draftSelection && anchors.length > 0 ? <button className="text-button" type="button" onClick={() => setDrawerMode('annotations')}>从标注添加</button> : null}
                </EmptyState>
              ) : null}
            </div>
            {!noteEditorOpen && (activeAnchor || draftSelection) ? (
              <button className="add-note-button" type="button" onClick={() => { setNoteBody(''); setNoteEditorOpen(true); setNoteSaveError(null); setNoteSaved(false); }}>
                <Icon name="plus" size={16} /> 添加笔记
              </button>
            ) : null}
            {noteSaved && !noteEditorOpen ? <p className="note-status">已保存</p> : null}
          </section>
          </>
        ) : null}

        {drawerMode === 'ai' ? (
          <>
          {conversation?.agentTasks?.length ? (
            <details className="agent-task-timeline" open={conversation.agentTasks.some((task) => task.status === 'running' || task.status === 'awaiting_user')}>
              <summary>
                <span>协作过程 · {conversation.agentTasks.length}</span>
                <small>{conversation.agentTasks.at(-1)?.status === 'running' ? '进行中' : conversation.agentTasks.at(-1)?.status === 'awaiting_user' ? '需要操作' : '已更新'}</small>
              </summary>
              <div className="agent-task-list">
                {conversation.agentTasks.map((task) => (
                  <article className={`agent-task-item ${task.status}`} key={task.taskId}>
                    <div className="agent-task-route">
                      <strong>{task.sourceBook} Agent</strong>
                      <span aria-hidden="true">→</span>
                      <strong>{task.intent === 'implement' ? 'Codex' : `${task.targetBook ?? '目标书籍'} Agent`}</strong>
                      <small>{task.status === 'running' ? '进行中' : task.status === 'awaiting_user' ? '等待操作' : task.status === 'completed' ? '完成' : task.status === 'failed' ? '失败' : '已取消'}</small>
                    </div>
                    <p>{task.goal}</p>
                    {task.workspacePath ? <code>{task.workspacePath}</code> : null}
                    <details className="agent-task-details">
                      <summary>查看处理详情</summary>
                      <p>{task.details}</p>
                    </details>
                  </article>
                ))}
              </div>
            </details>
          ) : null}
          <div className="ai-workspace-status">
            <div className="ai-status-orb" aria-hidden="true"><span /></div>
            <div className="ai-status-copy">
              <strong>阅读助手</strong>
              <span>{openedDocument?.name ?? '打开一本书后，可以直接提问'}</span>
            </div>
            <span className="ai-status-indicator">{aiSettings?.hasApiKey ? '已配置' : '未配置'}</span>
          </div>
          <div className="ai-view-tabs" role="tablist" aria-label="AI 对话视图">
            <button
              type="button"
              role="tab"
              data-active={aiView === 'chat'}
              className={`ai-view-tab${aiView === 'chat' ? ' active' : ''}`}
              aria-selected={aiView === 'chat'}
              onClick={() => setAiView('chat')}
            >
              对话
            </button>
            <button
              type="button"
              role="tab"
              data-active={aiView === 'list'}
              className={`ai-view-tab${aiView === 'list' ? ' active' : ''}`}
              aria-selected={aiView === 'list'}
              onClick={() => setAiView('list')}
            >
              历史
            </button>
          </div>
          {aiView === 'list' ? (
            <div key="history" className="ai-view-panel">
            <section className="session-queue" aria-labelledby="session-queue-title">
              <div className="session-queue-header">
                <h3 id="session-queue-title">本书对话历史</h3>
                <span>{conversationSessions.length} 条</span>
              </div>
              {conversationSessions.length > 0 ? (
                <div className="session-list">
                  {conversationSessions.map((session) => (
                    <div
                      className={`session-item${session.conversationId === conversationId ? ' active' : ''}`}
                      key={session.conversationId}
                    >
                      <button
                        className="session-main"
                        type="button"
                        onClick={() => void openConversationSession(session)}
                        aria-current={session.conversationId === conversationId ? 'true' : undefined}
                      >
                        <span className="session-main-topline"><span className="session-icon" aria-hidden="true">✦</span><span className="session-quote">{session.title}</span>{session.status === 'running' ? <span className="session-running-dot" title="正在回答" /> : null}</span>
                        <span className="session-meta"><span>第 {session.pageIndex + 1} 页</span><span className="session-meta-separator">·</span><span>{formatSessionTime(session.lastUsedAt)}</span>{session.status === 'running' ? <span className="session-running-label">正在回答</span> : null}</span>
                      </button>
                      <button
                        className="session-delete"
                        type="button"
                        aria-label="删除该对话"
                        onClick={() => void deleteConversationSession(session.conversationId)}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="session-empty">当前文档还没有 AI 对话。</p>
              )}
            </section>
            </div>
          ) : (
          <div key="chat" className="ai-view-panel">
          <>
          {conversation && conversation.contextAnchors.length > 0 ? (
            <section className="conversation-context-anchors" aria-label="参考原文">
              <details>
                <summary>参考原文 · {conversation.contextAnchors.length}</summary>
                <div className="context-anchor-list">
                  {conversation.contextAnchors.map((anchor) => (
                    <button className="context-anchor-item" type="button" key={anchor.id} onClick={() => navigateToContextAnchor(anchor)} title="查看原文">
                      <small>第 {anchor.pageIndex + 1} 页 <Icon name="right" size={12} /></small>
                      <span>{anchor.quote}</span>
                    </button>
                  ))}
                </div>
              </details>
            </section>
          ) : null}
          {conversation ? (
          <section className="drawer-section conversation-panel">
              <div className="document-conversation-toolbar" aria-label="对话操作">

                <div className="document-conversation-actions">
                  <button type="button" title="保留当前记录，开始新的讨论" onClick={() => void openFreshDocumentConversation()} disabled={conversationRunning || savingProposal}><Icon name="plus" size={14} />新话题</button>
                </div>
              </div>
            <div className="conversation-messages" ref={conversationMessagesRef} onScroll={(event) => {
              const list = event.currentTarget;
              followConversationRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
            }} aria-label="对话消息">
              {transcriptMessages.map((message, index) => (
                // Turns append in order. These slots survive pending → persisted
                // IDs and streaming → saved answers without replaying an entrance.
                <Fragment key={`${conversationId}-${index}`}>
                  <div className={`conversation-message ${message.role}${message.streaming ? ' streaming' : ''}`} data-message-id={message.id}>
                    <div className="conversation-message-meta">
                      <span className="conversation-avatar" aria-hidden="true">{message.role === 'user' ? '你' : '✦'}</span>
                      <small>{message.role === 'user' ? '你' : 'AI 助手'}</small>
                      <span className="conversation-message-state">{message.streaming ? <span className="streaming-label">正在生成</span> : <time>{formatSessionTime(message.createdAt)}</time>}</span>
                    </div>
                    {message.images?.length ? <div className="conversation-image-grid">{message.images.map((image, index) => <img key={`${message.id}-image-${index}`} src={`data:${image.mimeType};base64,${image.data}`} alt={`用户上传图片 ${index + 1}`} />)}</div> : null}
                    {message.role === 'assistant'
                      ? <MarkdownContent source={message.content || ''} />
                      : <p>{message.content}</p>}
                    {message.interrupted ? <small>回答未完成，可以继续追问</small> : null}
                    {message.role === 'assistant' && message.content.trim() && !message.streaming ? (
                      <div className="assistant-message-actions">
                        <button type="button" onClick={() => void copyAssistantMessage(message)}>{copiedMessageId === message.id ? '已复制' : '复制'}</button>
                        {message.id === latestAnswer?.id && conversation.contextAnchors.length > 0 ? (
                          <button className="answer-save-note" type="button" onClick={() => void saveAnswerAsNote(message.content)} disabled={conversationRunning || savingProposal} title={`附在第 ${latestNoteSource!.pageIndex + 1} 页原文处`}>
                            {savingProposal ? '保存中…' : '存为笔记'}
                          </button>
                        ) : null}
                      </div>
                    ) : message.streaming ? <div className="assistant-message-actions-placeholder" aria-hidden="true" /> : null}
                  </div>
                  {message.id === latestUserMessageId && toolActivities.length > 0 ? (
                    <ToolActivityDisclosure activities={toolActivities} processing={conversationRunning} waitingForAnswer={conversationRunning && !assistantDraft} />
                  ) : null}
                </Fragment>
              ))}
              {conversationRunning && !assistantDraft && toolActivities.length === 0 ? <div className="conversation-response-status" role="status"><span className="response-spinner" aria-hidden="true" />正在准备回答</div> : null}
              {renderedConversationMessages.length === 0 && !assistantDraft ? (
                <div className="reading-chat-empty">
                  <Icon name="assistant" size={26} />
                  <button type="button" onClick={() => void sendConversationMessage(draftSelection ? '请用容易理解的语言解释这段原文，指出关键概念，并给一个例子。' : '请概括当前页的重点，用容易理解的语言解释关键概念。')} disabled={!aiSettings?.hasApiKey || conversationRunning || savingProposal}>解释{draftSelection ? '这段文字' : '当前页'}</button>
                </div>
              ) : null}
            </div>
            <div className="reading-context-hint">
              <span className="context-chip"><span className="context-chip-dot" aria-hidden="true" />{draftSelection ? `选中文字 · 第 ${draftSelection.pageIndex + 1} 页` : `当前页面 · 第 ${currentPage} 页`}</span>
              {draftSelection ? <button type="button" aria-label="取消本次选区引用" onClick={() => {
                draftSelectionRef.current = null;
                setDraftSelection(null);
                setSelectionPreview(null);
                setSelectionActionPosition(null);
                window.getSelection()?.removeAllRanges();
              }}>×</button> : null}
            </div>
            <div className="conversation-input" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); addConversationImages(event.dataTransfer.files); }}>
              {conversationImages.length > 0 ? <div className="conversation-image-preview" aria-label="待发送图片">{conversationImages.map((image, index) => <div className="conversation-image-preview-item" key={`${image.name}-${index}`}><img src={image.url} alt={image.name} /><button type="button" onClick={() => setConversationImages((current) => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`移除${image.name}`}>×</button></div>)}</div> : null}
              <textarea ref={conversationInputRef} value={conversationDraft} onChange={(event) => setConversationDraft(event.target.value)} onPaste={(event) => { const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/')); if (files.length > 0) { event.preventDefault(); addConversationImages(files); } }} onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void sendConversationMessage();
                }
              }} placeholder={draftSelection ? '想问这段文字什么？' : '直接提问，或继续追问…'} aria-label="向 AI 提问" disabled={speechRecognitionState !== 'idle'} />
              <input className="conversation-image-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple onChange={(event) => { if (event.target.files) addConversationImages(event.target.files); event.currentTarget.value = ''; }} aria-label="上传图片" />
              <button className="conversation-attach-button" type="button" onClick={(event) => event.currentTarget.parentElement?.querySelector<HTMLInputElement>('.conversation-image-input')?.click()} aria-label="添加图片" title="添加图片"><span aria-hidden="true">＋</span></button>
              <button
                className={`speech-input-button${speechRecognitionState !== 'idle' ? ' listening' : ''}`}
                type="button"
                onClick={toggleSpeechRecognition}
                disabled={conversationRunning || savingProposal || !aiSettings?.hasApiKey || speechRecognitionState === 'transcribing'}
                aria-label={speechRecognitionState === 'idle' ? '开始语音输入' : '停止语音输入'}
                aria-keyshortcuts="Y"
                title={speechRecognitionState === 'idle' ? '开始语音输入（按住 Y 可对当前页提问）' : '停止语音输入'}
              >
                <span className="speech-icon" aria-hidden="true"><span /></span>
              </button>
            </div>
            <AnimatePresence initial={false}>
              {speechRecognitionState === 'listening' ? <motion.p className="voice-status" role="status" initial={readingMotion.enter} animate={{ opacity: 1, y: 0 }} exit={readingMotion.exit} transition={readingMotion.transition}><span className="voice-status-dot" />正在听写 · 临时结果会随语音修正</motion.p> : speechRecognitionState === 'transcribing' ? <motion.p className="voice-status transcribing" role="status" initial={readingMotion.enter} animate={{ opacity: 1, y: 0 }} exit={readingMotion.exit} transition={readingMotion.transition}><span className="voice-status-dot" />正在整理最终转写…</motion.p> : null}
            </AnimatePresence>
            <div className="conversation-actions">
              {conversationRunning ? <button className="stop-generation" type="button" onClick={() => conversationId && void window.shuding.abortConversation(conversationId)}><span className="stop-generation-icon" aria-hidden="true" />停止生成</button> : <button className="primary send-button" type="button" onClick={() => void sendConversationMessage()} disabled={savingProposal || (!conversationDraft.trim() && conversationImages.length === 0) || !aiSettings?.hasApiKey}><span>发送</span><kbd>↵</kbd></button>}
              {!conversationRunning ? <small className="send-key-hint">Enter 发送 · Shift+Enter 换行</small> : null}
            </div>
            <span className="conversation-completion-status" role="status" aria-atomic="true">{!conversationRunning && transcriptMessages.at(-1)?.role === 'assistant' ? transcriptMessages.at(-1)?.interrupted ? '回答已停止。' : '回答已完成。' : ''}</span>
            {!aiSettings?.hasApiKey ? <button className="text-button" type="button" onClick={() => { setSettingsTab('ai'); setSettingsOpen(true); }}>连接 AI 服务</button> : null}
            {speechRecognitionError ? <p className="note-status error">{speechRecognitionError}</p> : null}
            {conversationError ? <p className="note-status error">{conversationError}</p> : null}
            {conversationNoteStatus ? <p className="note-status" role="status">{conversationNoteStatus}</p> : null}
            {pendingProposal ? (
              <div className="proposal-preview">
                <h3>AI 笔记建议</h3>
                  <textarea
                    value={ephemeralSummary}
                    onChange={(event) => setEphemeralSummary(event.target.value)}
                    placeholder={pendingProposal.body}
                    aria-label="编辑 AI 笔记建议"
                  />
                <div className="conversation-actions">
                  <button className="primary" type="button" onClick={() => void acceptProposal()} disabled={savingProposal || conversationRunning || conversation.contextAnchors.length === 0}>
                    {savingProposal ? '加入中' : '加入笔记'}
                  </button>
                  <button type="button" onClick={() => void discardProposal()} disabled={savingProposal}>丢弃建议</button>
                </div>
              </div>
            ) : null}
            {bookIndexConsent ? (
              <div className="book-index-consent">
                <h3>准备本书内容</h3>
                <p>在本机识别扫描页，让检索覆盖整本书。可以随时暂停。</p>
                <div className="conversation-actions">
                  <button className="primary" type="button" onClick={() => void respondToBookIndexConsent(true)} disabled={buildingBookIndex}>
                    {buildingBookIndex ? '正在准备' : '准备全书'}
                  </button>
                  <button type="button" onClick={() => void respondToBookIndexConsent(false)} disabled={buildingBookIndex}>稍后</button>
                </div>
              </div>
            ) : null}
            {conversation.context.kind === 'document' && bookIndexStatus === 'declined' && !bookIndexConsent ? (
              <div className="book-index-declined">
                <span>仍可按需读取书页。</span>
                <button type="button" onClick={() => void retryBookIndexConsent()}>准备全书</button>
              </div>
            ) : null}
            {buildingBookIndex && bookIndexProgress ? (
              <div className="book-index-progress" role="status" aria-live="polite">
                <div className="book-index-progress-heading">
                  <span>{bookIndexProgress.phase === 'saving' ? '正在保存索引' : '正在建立本书索引'}</span>
                  <strong>{bookIndexProgress.current} / {bookIndexProgress.total} 页</strong>
                  <button type="button" onClick={cancelBookIndex} disabled={bookIndexProgress.phase === 'saving'}>取消</button>
                </div>
                <div className="book-index-progress-track" aria-hidden="true">
                  <span style={{ width: `${Math.round((bookIndexProgress.current / Math.max(bookIndexProgress.total, 1)) * 100)}%` }} />
                </div>
              </div>
            ) : null}
          </section>
          ) : (
            <section className="drawer-section ai-empty-state">
              <EmptyState icon="assistant">
                <button className="primary" type="button" onClick={() => { if (aiSettings?.hasApiKey) void openDocumentConversation(); else { setSettingsTab('ai'); setSettingsOpen(true); } }}>{aiSettings?.hasApiKey ? '开始提问' : '连接 AI 服务'}</button>
              </EmptyState>
              {conversationError ? <p className="note-status error">{conversationError}</p> : null}
            </section>
          )}
          </>
          </div>
          )}
          </>
        ) : null}
      </motion.aside>
      ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
      {selectionActionPosition && draftSelection ? (
        <div
          className="selection-action-bar"
          style={{ left: selectionActionPosition.left, top: selectionActionPosition.top }}
          onMouseDown={(event) => event.preventDefault()}
          role="toolbar"
          aria-label="所选文本操作"
        >
          <button type="button" onClick={() => void saveDraftHighlight()}>添加高亮</button>
          <button type="button" onClick={() => void askAiAboutDraft('请用容易理解的语言解释这段原文，指出关键概念，并给一个例子。')} disabled={conversationRunning || savingProposal || !aiSettings?.hasApiKey}>解释一下</button>
          <button type="button" onClick={openDraftNoteEditor}>添加笔记</button>
          <button type="button" onClick={() => void askAiAboutDraft()}>询问 AI</button>
          <button type="button" onClick={() => void captureSelectionAsFloatingWindow()} title="截图为浮动窗口 (Ctrl+Shift+F)">截图</button>
          <button type="button" onClick={() => void copyDraftSelection()}>复制</button>
        </div>
      ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
      {selectionActionError ? <motion.p className="selection-action-error" role="status" initial={readingMotion.enter} animate={{ opacity: 1, y: 0, scale: 1 }} exit={readingMotion.exit} transition={readingMotion.transition}>{selectionActionError}</motion.p> : null}
      {anchorContextMenu ? (() => {
        const anchor = anchors.find((item) => item.id === anchorContextMenu.anchorId);
        if (!anchor) return null;
        const hasNotes = notesForAnchor(anchor.id).length > 0;
        return (
          <motion.div
            className="anchor-context-menu"
            role="menu"
            aria-label="高亮操作"
            style={{ left: anchorContextMenu.left, top: anchorContextMenu.top }}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => event.stopPropagation()}
            initial={readingMotion.enter}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={readingMotion.exit}
            transition={readingMotion.transition}
          >
            <button type="button" role="menuitem" onClick={() => openAnchorConversation(anchor)}>询问 AI</button>
            <button type="button" role="menuitem" onClick={() => openAnchorNotes(anchor)}>{hasNotes ? '查看笔记' : '添加笔记'}</button>
            <button type="button" role="menuitem" onClick={() => void copyAnchorQuote(anchor)}>复制高亮文本</button>
            <div className="anchor-context-divider" role="separator" />
            <button className="danger" type="button" role="menuitem" onClick={() => { setAnchorContextMenu(null); void deleteCurrentAnchor(anchor); }}>删除高亮</button>
          </motion.div>
        );
      })() : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
      {confirmationRequest ? (
        <motion.div className="confirm-backdrop" role="presentation" onMouseDown={() => resolveConfirmation(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={readingMotion.transition}>
          <section
            ref={confirmationDialogRef}
            className="confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            aria-describedby="confirm-message"
            onMouseDown={(event) => event.stopPropagation()}
            onKeyDown={trapFocus}
          >
            <h2 id="confirm-title">{confirmationRequest.title}</h2>
            <p id="confirm-message">{confirmationRequest.message}</p>
            <div className="confirm-actions">
              <button autoFocus type="button" onClick={() => resolveConfirmation(false)}>取消</button>
              <button className="danger" type="button" onClick={() => resolveConfirmation(true)}>
                {confirmationRequest.confirmLabel ?? '确认'}
              </button>
            </div>
          </section>
        </motion.div>
      ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
      {agentTaskApproval ? (
        <motion.div className="confirm-backdrop" role="presentation" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={readingMotion.transition}>
          <motion.section className="confirm-dialog agent-task-approval" role="alertdialog" aria-modal="true" aria-labelledby="agent-task-approval-title" onMouseDown={(event) => event.stopPropagation()} initial={readingMotion.enter} animate={{ opacity: 1, y: 0, scale: 1 }} exit={readingMotion.exit} transition={readingMotion.transition}>
            <h2 id="agent-task-approval-title">允许 Codex 修改项目？</h2>
            <p>{agentTaskApproval.goal}</p>
            <dl>
              <div><dt>工作区</dt><dd><code>{agentTaskApproval.workspacePath}</code></dd></div>
              <div><dt>执行者</dt><dd>本机 Codex CLI</dd></div>
              <div><dt>权限</dt><dd>仅允许在所选工作区内读写并运行测试</dd></div>
            </dl>
            <div className="confirm-actions">
              <button type="button" onClick={() => void resolveCodexTask(false)} disabled={resolvingAgentTask}>取消</button>
              <button className="primary" type="button" onClick={() => void resolveCodexTask(true)} disabled={resolvingAgentTask}>{resolvingAgentTask ? '提交中' : '允许并运行 Codex'}</button>
            </div>
          </motion.section>
        </motion.div>
      ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
      {settingsOpen ? (
        <motion.div className="settings-backdrop" role="presentation" onMouseDown={closeSettings} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={readingMotion.transition}>
          <motion.section ref={settingsModalRef} className={'settings-modal' + (settingsTab === 'appearance' ? ' settings-appearance' : '')} role="dialog" aria-modal="true" aria-labelledby="settings-title" onMouseDown={(event) => event.stopPropagation()} onKeyDown={trapFocus} initial={readingMotion.enter} animate={{ opacity: 1, y: 0, scale: 1 }} exit={readingMotion.exit} transition={readingMotion.transition}>
            <div className="modal-header">
              <h2 id="settings-title">设置</h2>
              <button type="button" className="drawer-close" onClick={closeSettings} aria-label="关闭设置" title="关闭设置"><Icon name="close" size={17} /></button>
            </div>
            <div className="settings-tabs" role="tablist" aria-label="设置分类" onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const pages = workbenchState.settings;
              const index = pages.findIndex(page => page.id === settingsTab);
              const tab = pages[event.key === 'Home' ? 0 : event.key === 'End' ? pages.length - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + pages.length) % pages.length]?.id;
              if (tab) { setSettingsTab(tab); document.getElementById('settings-tab-' + tab)?.focus(); }
            }}>
              {workbenchState.settings.map(page => <button key={page.id} id={'settings-tab-' + page.id} role="tab" aria-selected={settingsTab === page.id} aria-controls={'settings-' + page.id} tabIndex={settingsTab === page.id ? 0 : -1} onClick={() => setSettingsTab(page.id)}>{page.title}</button>)}
            </div>
            {settingsTab === 'appearance' ? <AppearancePanel /> : settingsTab !== 'ai' ? <ExtensionSettings id={settingsTab} /> : <div className="ai-settings-panel" role="tabpanel" id="settings-ai" aria-labelledby="settings-tab-ai">
              <h3>AI 服务</h3>
              <label>
                <span>服务地址</span>
                <input type="url" spellCheck={false} value={aiBaseUrl} onChange={(event) => { setAiBaseUrl(event.target.value); setAiSettingsSaved(false); }} placeholder="https://…/v1" />
              </label>
              <label>
                <span>模型</span>
                <input spellCheck={false} value={aiModelId} onChange={(event) => { setAiModelId(event.target.value); setAiSettingsSaved(false); }} placeholder="模型 ID" />
              </label>
              <label>
                <span>API Key</span>
                <input type="password" autoComplete="off" value={aiApiKey} onChange={(event) => { setAiApiKey(event.target.value); setAiSettingsSaved(false); }} placeholder={aiSettings?.hasApiKey ? '••••••••' : '输入 API Key'} />
                <small>{aiSettings?.hasApiKey ? '留空保留现有密钥' : '仅保存在系统安全存储中'}</small>
              </label>
              <div className="settings-save-row">
                <span className="settings-save-status" role="status">{aiSettingsSaved ? <><Icon name="check" size={15} />已保存</> : null}</span>
                <button className="primary" type="button" onClick={() => void saveAiConfiguration()} disabled={savingAiSettings || !aiBaseUrl.trim() || !aiModelId.trim()}>
                  {savingAiSettings ? '保存中…' : '保存'}
                </button>
              </div>
              <details className="settings-shortcuts">
                <summary>快捷键</summary>
                <div><span>专注模式</span><kbd>Ctrl / ⌘ Shift Enter</kbd></div>
                <div><span>当前页语音提问</span><kbd>按住 Y</kbd></div>
                <div><span>截图</span><kbd>Ctrl Shift F</kbd></div>
                <div><span>分屏</span><kbd>Ctrl Shift P</kbd></div>
                <div><span>关闭面板</span><kbd>Esc</kbd></div>
              </details>
              {!aiSettings?.keyStorageAvailable ? <p className="note-status error">安全凭据存储不可用（{aiSettings?.keyStorageBackend ?? 'unknown'}）。Base URL 和模型会保存，但 API Key 不会保存。</p> : null}
              {aiSettingsError ? <p className="note-status error">{aiSettingsError}</p> : null}
            </div>}
          </motion.section>
        </motion.div>
      ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {floatingScreenshots.map((screenshot) => (
          <FloatingScreenshot
            key={screenshot.id}
            imageDataUrl={screenshot.imageDataUrl}
            title={`截图 ${floatingScreenshots.findIndex((item) => item.id === screenshot.id) + 1}`}
            initialPosition={screenshot.position}
            zIndex={screenshot.zIndex}
            onClose={() => removeFloatingScreenshot(screenshot.id)}
            onFocus={() => focusFloatingScreenshot(screenshot.id)}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}
