import type { ReadingState, SaveReadingStateInput } from './models';

// Resume bookmarks only: reading/finish statistics are intentionally not part
// of this contract. Whitelist fields so older clients cannot reintroduce them.
export function validateReadingState(input: SaveReadingStateInput): ReadingState {
  if (!input || typeof input.documentFingerprint !== 'string' || !input.documentFingerprint.trim() || input.documentFingerprint.length > 160) throw new Error('无效的书籍');
  if (!Number.isFinite(input.scale) || input.scale < .25 || input.scale > 4 || !Number.isInteger(input.currentPage) || input.currentPage < 1 || input.currentPage > 100000 || !Number.isFinite(input.scrollTop) || input.scrollTop < 0) throw new Error('无效的阅读位置');
  if (input.pageOffset !== undefined && (!Number.isFinite(input.pageOffset) || input.pageOffset < 0 || input.pageOffset > 1)) throw new Error('无效的页内位置');
  if (input.pageCount !== undefined && (!Number.isInteger(input.pageCount) || input.pageCount < 1 || input.pageCount > 100000 || input.currentPage > input.pageCount)) throw new Error('无效的总页数');
  let location: ReadingState['location'];
  const value = input.location;
  if (value) {
    if (value.kind === 'pdf') {
      if (!Number.isInteger(value.pageIndex) || value.pageIndex < 0 || value.pageIndex >= 100000 || (value.pageOffset !== undefined && (!Number.isFinite(value.pageOffset) || value.pageOffset < 0 || value.pageOffset > 1))) throw new Error('无效的 PDF 阅读位置');
      location = { kind: 'pdf', pageIndex: value.pageIndex, ...(value.pageOffset === undefined ? {} : { pageOffset: value.pageOffset }) };
    } else if (value.kind === 'epub') {
      if (!Number.isInteger(value.spineIndex) || value.spineIndex < 0 || value.spineIndex > 100000 || typeof value.href !== 'string' || value.href.length > 4096 || /^[a-z][a-z0-9+.-]*:/i.test(value.href) || value.href.startsWith('//') || !Number.isFinite(value.progression) || value.progression < 0 || value.progression > 1 || (value.cfi !== undefined && (typeof value.cfi !== 'string' || !value.cfi.startsWith('epubcfi(') || value.cfi.length > 8192))) throw new Error('无效的 EPUB 阅读位置');
      location = { kind: 'epub', spineIndex: value.spineIndex, href: value.href, progression: value.progression, ...(value.cfi === undefined ? {} : { cfi: value.cfi }) };
    } else throw new Error('无效的阅读位置类型');
  }
  return {
    documentFingerprint: input.documentFingerprint, scale: input.scale, currentPage: input.currentPage, scrollTop: input.scrollTop,
    ...(input.pageOffset === undefined ? {} : { pageOffset: input.pageOffset }),
    ...(input.pageCount === undefined ? {} : { pageCount: input.pageCount }),
    ...(location ? { location } : {})
  };
}
