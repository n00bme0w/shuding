import type { Book, Rendition } from 'epubjs';
import type Section from 'epubjs/types/section';
import type Contents from 'epubjs/types/contents';
import { EpubCFI } from 'epubjs';
import type { ReaderUnit, VisibleRegion } from '../../../../packages/plugin-api';

type Unit = ReaderUnit & { spineIndex: number; cfi: string; point: string; textless: boolean };
/** Stable CFI ranges; independent of font, viewport and EPUB display pagination. Built on demand. */
export class EpubStructure {
  private units: Unit[] = [];
  private task: Promise<ReaderUnit[]> | undefined;
  private generation = 0;
  constructor(private book: () => Book | null, private rendition: () => Rendition | null, private host: () => HTMLElement | null) {}
  reset() { this.generation++; this.units = []; this.task = undefined; }
  async build() {
    if (this.task) return this.task;
    const book = this.book(), generation = this.generation;
    if (!book) return [];
    const task = (async () => {
      await book.ready;
      const result: Unit[] = [], sections: Section[] = [];
      book.spine.each((section: Section) => { const linear = section.linear as unknown; if (linear !== false && linear !== 'no') sections.push(section); });
      for (const section of sections) {
        if (this.generation !== generation) throw new Error('EPUB 会话已切换');
        await section.load(book.load.bind(book));
        const doc = section.document;
        const root = doc.body ?? doc.querySelector('body') ?? doc.documentElement;
        const walker = doc.createTreeWalker(root, 4, { acceptNode: node => node.textContent?.trim() && !node.parentElement?.closest('script,style,noscript') ? 1 : 2 });
        let first: Text | null = null, firstOffset = 0, length = 0, last: Text | null = null, lastOffset = 0;
        const emit = () => {
          const range = doc.createRange();
          if (first && last) { range.setStart(first, firstOffset); range.setEnd(last, lastOffset); } else range.selectNodeContents(root);
          const cfi = section.cfiFromRange(range); range.collapse(true); const point = section.cfiFromRange(range);
          result.push({ index: result.length, label: String(result.length + 1), target: point, cfi, point, characters: length, spineIndex: section.index, textless: !first });
          first = null; length = 0;
        };
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const text = node as Text;
          for (let offset = 0; offset < text.length;) {
            if (!first) { first = text; firstOffset = offset; }
            const count = Math.min(900 - length, text.length - offset); length += count; offset += count; last = text; lastOffset = offset;
            if (length === 900) emit();
          }
          if (result.length > 50000) throw new Error('EPUB 分段数量超出支持范围');
        }
        if (first || !result.some(unit => unit.spineIndex === section.index)) emit();
      }
      if (this.generation !== generation) throw new Error('EPUB 会话已切换');
      this.units = result; return result.map(({ index, label, target, characters }) => ({ index, label, target, characters }));
    })();
    this.task = task; task.catch(() => { if (this.task === task) this.task = undefined; }); return task;
  }
  info() {
    const current = this.rendition()?.currentLocation() as unknown as { start?: { cfi?: string; index?: number } } | undefined;
    const cfi = current?.start?.cfi, book = this.book();
    let index = this.units.findIndex(unit => unit.spineIndex === current?.start?.index);
    if (cfi && book) for (const unit of this.units) { if (new EpubCFI().compare(unit.point, cfi) <= 0) index = unit.index; else break; }
    return { count: this.units.length, current: Math.max(0, index) };
  }
  async navigate(index: number) { const unit = this.units[index]; if (!unit) throw new Error('阅读分段不可用'); await this.rendition()?.display(unit.point); }
  observe(): VisibleRegion[] {
    const rendition = this.rendition(), host = this.host(); if (!rendition || !host || !this.units.length) return [];
    const visible = rendition.getContents() as unknown as Contents[];
    const clip = host.getBoundingClientRect(), result: VisibleRegion[] = [];
    for (const contents of visible) {
      const doc = contents.document, iframe = doc.defaultView?.frameElement;
      if (!(iframe instanceof HTMLElement)) continue;
      const frame = iframe.getBoundingClientRect();
      for (const unit of this.units) {
        let range: Range | undefined;
        try { range = rendition.getRange(unit.cfi); } catch { continue; }
        if (!range || range.startContainer.ownerDocument !== doc) continue;
        const bounds = unit.textless ? doc.body.getBoundingClientRect() : range.getBoundingClientRect();
        const left = Math.max(clip.left, frame.left + bounds.left, 0), right = Math.min(clip.right, frame.left + bounds.right, innerWidth);
        const top = Math.max(clip.top, frame.top + bounds.top, 0), bottom = Math.min(clip.bottom, frame.top + bounds.bottom, innerHeight);
        if (right <= left || bottom <= top || !bounds.width || !bounds.height) continue;
        result.push({ unit: unit.index, viewId: 'epub', x: (left - frame.left - bounds.left) / bounds.width, y: (top - frame.top - bounds.top) / bounds.height, width: (right - left) / bounds.width, height: (bottom - top) / bounds.height, characters: unit.textless ? undefined : unit.characters, basis: 'epub-cfi-900-v1' });
      }
    }
    return result;
  }
}
