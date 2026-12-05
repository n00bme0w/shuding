import { getDocument, GlobalWorkerOptions, OPS, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import ePub, { type Book } from 'epubjs';
import type { KnowledgeProcessorBridge } from '../../shared/knowledge';
import type { KnowledgeDocument, KnowledgePage, KnowledgeProcessorCommand, KnowledgeProcessorEvent, KnowledgeSection } from '../../shared/knowledge';
import { CONTENT_PROFILE, knowledgeCancelled } from '../../shared/knowledge';

GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();
const bridge = (window as unknown as { knowledgeProcessor: KnowledgeProcessorBridge }).knowledgeProcessor;
type Entry = { document: KnowledgeDocument; pdf?: PDFDocumentProxy; epub?: Book; sections?: Array<{ label: string; href: string; index: number }> };
const documents = new Map<string, Entry>(), cancelled = new Set<string>(), renders = new Map<string, RenderTask>();
function assertLive(id: string) { if (cancelled.has(id)) throw knowledgeCancelled(); }
async function open(command: KnowledgeProcessorCommand): Promise<Entry> {
  const existing = documents.get(command.bookId);
  if (existing) { documents.delete(command.bookId); documents.set(command.bookId, existing); return existing; }
  if (!command.data) throw new Error('文档处理实例需要重新加载');
  let entry: Entry;
  if (command.kind === 'pdf') {
    const pdf = await getDocument({ data: new Uint8Array(command.data), isEvalSupported: false, useSystemFonts: true }).promise;
    try {
    assertLive(command.id);
    const [outline, labels, metadata] = await Promise.all([pdf.getOutline(), pdf.getPageLabels(), pdf.getMetadata()]);
    const sections: KnowledgeSection[] = [];
    async function visit(items: NonNullable<typeof outline>, level: number) {
      for (const item of items) {
        assertLive(command.id);
        try {
          const destination = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
          if (destination?.length) { const target = destination[0]; const index = typeof target === 'number' ? target : await pdf.getPageIndex(target); if (index >= 0 && index < pdf.numPages) sections.push({ id: 'outline-' + sections.length, title: item.title, level, startPage: index + 1, endPage: pdf.numPages }); }
        } catch { /* An invalid individual bookmark must not prevent text extraction. */ }
        if (item.items?.length && sections.length < 10000) await visit(item.items, level + 1);
      }
    }
    if (outline) await visit(outline, 1);
    sections.forEach((section, index) => { const next = sections.slice(index + 1).find(candidate => candidate.level <= section.level && candidate.startPage > section.startPage); section.endPage = next ? next.startPage - 1 : pdf.numPages; });
    const info = metadata.info as { Title?: string };
    entry = { pdf, document: { bookId: command.bookId, kind: 'pdf', title: info.Title?.trim() || 'PDF', pageCount: pdf.numPages, labels: labels ?? undefined, sections, profile: CONTENT_PROFILE } };
    assertLive(command.id);
    } catch (error) { await pdf.destroy(); throw error; }
  } else {
    const epub = ePub(command.data);
    try {
    await epub.ready; assertLive(command.id);
    const spine = (epub.spine as unknown as { spineItems: Array<{ index: number; href: string; linear: string | boolean }> }).spineItems.filter(section => section.linear !== false && section.linear !== 'no');
    const metadata = await epub.loaded.metadata;
    const navigation = await epub.loaded.navigation, titles = new Map<string,string>();
    function toc(items: Array<{ href: string; label: string; subitems?: typeof items }>) { for (const item of items) { const href = item.href.split('#')[0]; if (!titles.has(href)) titles.set(href,item.label.trim()); if (item.subitems) toc(item.subitems); } }
    toc(navigation.toc);
    const sections = spine.map((section, index) => ({ label: titles.get(section.href) || '第 ' + (index + 1) + ' 节', href: section.href, index: section.index }));
    entry = { epub, sections, document: { bookId: command.bookId, kind: 'epub', title: metadata.title || 'EPUB', pageCount: sections.length, sections: sections.map((section,index) => ({ id: 'spine-' + section.index, title: section.label, level: 1, startPage: index + 1, endPage: index + 1 })), profile: CONTENT_PROFILE } };
    assertLive(command.id);
    } catch (error) { epub.destroy(); throw error; }
  }
  documents.set(command.bookId, entry);
  while (documents.size > 2) { const key = documents.keys().next().value!; const old = documents.get(key)!; documents.delete(key); await old.pdf?.destroy(); old.epub?.destroy(); }
  return entry;
}
async function page(entry: Entry, command: KnowledgeProcessorCommand): Promise<Omit<KnowledgePage, 'revision' | 'updatedAt'>> {
  const index = command.pageIndex!; assertLive(command.id);
  if (entry.epub) {
    const sectionInfo = entry.sections![index], section = entry.epub.spine.get(sectionInfo.index);
    try {
    await section.load(entry.epub.load.bind(entry.epub)); assertLive(command.id);
    const root = section.document.body; const copy = root.cloneNode(true) as HTMLElement; copy.querySelectorAll('script,style,noscript').forEach(element => element.remove());
    const newline = String.fromCharCode(10);
    copy.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,pre,tr,blockquote').forEach(element => { element.before(section.document.createTextNode(newline)); element.after(section.document.createTextNode(newline)); });
    const text = (copy.textContent ?? '').trim();
    return { bookId: command.bookId, pageIndex: index, text, source: text ? 'native' : 'empty', label: sectionInfo.label, locator: sectionInfo.href };
    } finally { section.unload(); }
  }
  const pdfPage = await entry.pdf!.getPage(index + 1);
  try {
  const content = await pdfPage.getTextContent();
  const line = String.fromCharCode(10);
  const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? line : ' ') : '').join('').trim();
  let sparseScan = false;
  if (text.replaceAll(' ', '').length < 40) { const operators = await pdfPage.getOperatorList(); sparseScan = operators.fnArray.some(operator => [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].includes(operator)); }
  if (text && !sparseScan && !command.force) return { bookId: command.bookId, pageIndex: index, text, source: 'native', label: entry.document.labels?.[index] };
  const key = { documentFingerprint: command.bookId, pageIndex: index };
  const cached = !command.force ? await bridge.cached(key) : null; assertLive(command.id);
  if (cached) return { bookId: command.bookId, pageIndex: index, text: cached.text, source: 'ocr', ocr: cached, label: entry.document.labels?.[index] };
  if (command.ocr === false) return { bookId: command.bookId, pageIndex: index, text: '', source: 'empty' };
  const canvas = document.createElement('canvas');
  try {
    const base = pdfPage.getViewport({ scale: 1 }), viewport = pdfPage.getViewport({ scale: Math.min(3, 2600 / Math.max(base.width, base.height)) });
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d'); if (!context) throw new Error('无法准备识别图像');
    const render = pdfPage.render({ canvasContext: context, viewport, background: '#ffffff' }); renders.set(command.id, render);
    await render.promise; renders.delete(command.id); assertLive(command.id);
    // Keep pixels in memory. Chromium's file-backed Blob reader is unavailable
    // in some sandboxed Linux sessions even when the canvas itself is readable.
    const encoded = canvas.toDataURL('image/png').split(',')[1];
    if (!encoded) throw new Error('无法生成识别图像');
    const binary = atob(encoded), bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    const image = bytes.buffer; assertLive(command.id);
    const ocr = await bridge.recognize({ ...key, image, requestId: command.id, force: command.force }); assertLive(command.id);
    return { bookId: command.bookId, pageIndex: index, text: ocr.text, source: 'ocr', ocr, label: entry.document.labels?.[index] };
  } finally { renders.delete(command.id); canvas.width = canvas.height = 0; }
  } finally { pdfPage.cleanup(); }
}
bridge.subscribe((event: KnowledgeProcessorEvent) => {
  if (event.type === 'cancel') { cancelled.add(event.id); renders.get(event.id)?.cancel(); return; }
  if (event.type === 'close') { for (const entry of documents.values()) { void entry.pdf?.destroy(); entry.epub?.destroy(); } documents.clear(); return; }
  void (async () => {
    try { const entry = await open(event); assertLive(event.id); if (event.type === 'describe') bridge.respond({ id: event.id, document: entry.document }); else bridge.respond({ id: event.id, page: await page(entry, event) }); }
    catch (error) { bridge.respond({ id: event.id, error: (event.type === 'page' ? '第 ' + (event.pageIndex! + 1) + ' 页读取失败：' : '文档结构读取失败：') + (error instanceof Error ? error.message : String(error)) }); }
    finally { cancelled.delete(event.id); }
  })();
});
