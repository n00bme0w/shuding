import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from '@earendil-works/pi-ai';
import type { DocumentKnowledgeService } from '../../features/knowledge/service';
import type { KnowledgeEvidence, KnowledgeHit, KnowledgePassage, KnowledgeRangeResult } from '../../shared/knowledge';

const anchor = Type.Optional(Type.String({ maxLength: 128 }));
const outlineSchema = Type.Object({ anchor });
const pagesSchema = Type.Object({ anchor, startPage: Type.Integer({ minimum: 1 }), endPage: Type.Optional(Type.Integer({ minimum: 1 })), offset: Type.Optional(Type.Integer({ minimum: 0 })) });
const coverageSchema = Type.Object({ anchor, startPage: Type.Optional(Type.Integer({ minimum: 1 })), endPage: Type.Optional(Type.Integer({ minimum: 1 })) });
const sectionSchema = Type.Object({ anchor, sectionId: Type.String({ minLength: 1, maxLength: 200 }), startPage: Type.Optional(Type.Integer({ minimum: 1 })) });
const planSchema = Type.Object({ anchor, startChapter: Type.Integer({ minimum: 1, maximum: 1000 }), endChapter: Type.Integer({ minimum: 1, maximum: 1000 }) });
const prepareSchema = Type.Object({ anchor, wait: Type.Optional(Type.Boolean()), semantic: Type.Optional(Type.Boolean()) });
const searchSchema = Type.Object({ anchor, query: Type.String({ minLength: 1, maxLength: 1000 }), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })) });
type Hooks = { assertLive?(anchor?: string): void; evidence: KnowledgeEvidence[]; onEvidence?(pages: KnowledgePassage[]): void; onSearch?(hits: KnowledgeHit[]): void; onAction?(message: string): void; includeSearch?: boolean };
const result = (value: unknown) => { const text = JSON.stringify(value); return { content: [{ type: 'text' as const, text }], details: { text } }; };
function ranges(values: number[]) { const output: Array<[number, number]> = []; for (const value of values) { const last = output.at(-1); if (last && last[1] === value - 1) last[1] = value; else output.push([value,value]); } return output; }
function chapterOrdinal(title: string): number | undefined {
  const match = title.trim().match(/^(?:chapter[ .]*([0-9]+)|第\s*([0-9一二三四五六七八九十百千零〇两]+)\s*章|([0-9]+)(?:[、 ]+|\.(?![0-9])))/i);
  if (!match) return;
  const value = match[1] ?? match[2] ?? match[3];
  if (/^[0-9]+$/.test(value)) return Number(value);
  const digits: Record<string,number> = { 零:0, 〇:0, 一:1, 二:2, 两:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9 };
  let total = 0, digit = 0;
  for (const character of value) {
    if (character in digits) digit = digits[character];
    else { total += (digit || 1) * (({ 十:10, 百:100, 千:1000 } as Record<string,number>)[character] ?? 0); digit = 0; }
  }
  return total + digit;
}

export function createKnowledgeTools(service: DocumentKnowledgeService, bookId: string, hooks: Hooks): AgentTool[] {
  function record(value: KnowledgeRangeResult) {
    hooks.assertLive?.();
    for (const page of value.pages) {
      const existing = hooks.evidence.find(item => item.bookId === bookId && item.pageIndex === page.pageIndex && item.revision === page.revision && item.offset === page.offset && item.end === page.end);
      if (!existing) hooks.evidence.push({ bookId, pageIndex: page.pageIndex, revision: page.revision, offset: page.offset, end: page.end, characters: page.characters, label: page.label, locator: page.locator });
    }
    hooks.onEvidence?.(value.pages);
    return { bookId, title: value.document.title, kind: value.document.kind, unit: value.document.kind === 'pdf' ? 'physical PDF page' : 'EPUB spine section', totalPages: value.document.pageCount, pages: value.pages.map(page => ({ ...page, page: page.pageIndex + 1 })), preparedCoverage: value.coverage, completeReadOfReturnedRange: value.complete, continuation: 'If nextOffset is present, read that single page with offset=nextOffset before claiming it was fully read.' };
  }
  const outline: AgentTool<typeof outlineSchema, { text: string }> = { name: 'get_book_outline', label: 'Read book structure', description: 'Read the book outline and source coverage without requiring a full-book index. PDF page numbers are physical viewer pages, not printed labels. Inferred headings are marked. Use this to establish chapter boundaries.', parameters: outlineSchema, executionMode: 'sequential', async execute(_id, params, signal) { hooks.assertLive?.(params.anchor); return result({ document: await service.describe(bookId, signal), coverage: service.status(bookId) }); } };
  const pages: AgentTool<typeof pagesSchema, { text: string }> = { name: 'read_book_pages', label: 'Read book pages', description: 'Read original text from any continuous 1–8 physical pages of this scoped book. Scanned pages are OCRed on demand, sharing cache and work with background preparation. Use nextOffset to finish long pages. Reading does not move the reader viewport.', parameters: pagesSchema, executionMode: 'sequential', async execute(_id, params, signal) { hooks.assertLive?.(params.anchor); hooks.onAction?.('正在读取第 ' + params.startPage + '–' + (params.endPage ?? params.startPage) + ' 页'); const value = await service.readRange({ bookId, startPage: params.startPage, endPage: params.endPage, offset: params.offset, characters: 16000 }, signal); hooks.assertLive?.(params.anchor); return result(record(value)); } };
  const coverage: AgentTool<typeof coverageSchema, { text: string }> = { name: 'get_book_coverage', label: 'Check reading coverage', description: 'Distinguish prepared/searchable pages from pages actually read as evidence in this task. Check this before claiming an entire range or chapter was read. Missing ranges and unprepared pages must be disclosed.', parameters: coverageSchema, executionMode: 'sequential', async execute(_id, params, signal) { hooks.assertLive?.(params.anchor); const document = await service.describe(bookId, signal), start = params.startPage ?? 1, end = params.endPage ?? document.pageCount; if (start < 1 || end < start || end > document.pageCount) throw new Error('范围超出文档'); const value = service.evidenceCoverage(bookId, hooks.evidence, start, end); return result({ bookId, preparation: service.status(bookId), evidenceReading: { startPage: start, endPage: end, fullyReadCount: value.fullyReadPages.length, missingCount: value.missingPages.length, missingRanges: ranges(value.missingPages), complete: value.complete } }); } };
  const section: AgentTool<typeof sectionSchema, { text: string }> = { name: 'read_book_section', label: 'Read book section', description: 'Read up to 8 pages from a known outline section, including adjacent pages within its range. Continue at nextPage and finish per-page nextOffset cursors. The outline sectionId establishes scope; a retrieved excerpt alone does not complete a chapter.', parameters: sectionSchema, executionMode: 'sequential', async execute(_id, params, signal) { hooks.assertLive?.(params.anchor); const document = await service.describe(bookId, signal), section = document.sections.find(item => item.id === params.sectionId); if (!section) throw new Error('没有找到该章节，请先读取目录'); const start = params.startPage ?? section.startPage; if (start < section.startPage || start > section.endPage) throw new Error('页码不在该章节内'); hooks.onAction?.('正在读取《' + section.title + '》'); const end = Math.min(section.endPage, start + 7), value = await service.readRange({ bookId, startPage: start, endPage: end, characters: 16000 }, signal); return result({ ...record(value), section, nextPage: end < section.endPage ? end + 1 : undefined }); } };
  const plan: AgentTool<typeof planSchema, { text: string }> = { name: 'plan_book_reading', label: 'Plan chapter coverage', description: 'Establish the exact scope for comprehensive chapter tasks, such as all algorithms in chapters 1–8. Returns chapter ranges and distinguishes native/inferred outline order. It does not mark any text as read. If boundaries are unavailable, prepare content or state the limitation rather than inventing chapter pages.', parameters: planSchema, executionMode: 'sequential', async execute(_id, params, signal) {
    hooks.assertLive?.(params.anchor); const document = await service.describe(bookId, signal);
    const minimum = Math.min(...document.sections.map(item => item.level));
    const top = document.sections.filter(item => item.level === minimum);
    const labelled = document.sections.filter(item => chapterOrdinal(item.title) !== undefined);
    const start = params.startChapter, end = params.endChapter;
    if (end < start || end-start > 99) throw new Error('章节范围无效或过大');
    const selected = labelled.length ? labelled.filter(item => { const ordinal = chapterOrdinal(item.title)!; return ordinal >= start && ordinal <= end; }) : top.slice(start - 1, end);
    const missingChapters = Array.from({length:end-start+1},(_,index)=>start+index).filter(ordinal=>labelled.filter(item=>chapterOrdinal(item.title)===ordinal).length!==1);
    return result({ bookId, requestedChapters: { start, end }, status: labelled.length && !missingChapters.length ? 'scope_established' : 'chapter_boundaries_incomplete', missingOrAmbiguousChapters: missingChapters, selectionBasis: labelled.length ? 'explicit-chapter-number' : 'top-level-outline-order-needs-verification', inferred: selected.some(item => item.inferred), sections: selected, preparation: service.status(bookId), next: 'Verify inferred or ambiguous boundaries. Read every selected range, follow all continuation cursors, then call get_book_coverage. Search is supplemental evidence, not proof of comprehensive coverage.' });
  } };
  const prepare: AgentTool<typeof prepareSchema, { text: string }> = { name: 'prepare_book_content', label: 'Prepare book content', description: 'Prepare local book text and its incremental keyword index, including scanned pages. Use for explicitly requested broad reading or a user-requested full-book preparation. Semantic indexing is optional and never blocks basic search. Set wait=true to continue this task after preparation; pausing is available in the reader.', parameters: prepareSchema, executionMode: 'sequential', async execute(_id, params, signal) { hooks.assertLive?.(params.anchor); hooks.onAction?.('正在准备本书内容'); const status = await service.prepare(bookId, params.semantic !== false); return result(params.wait ? await service.waitForPreparation(bookId, signal) : status); } };
  const search: AgentTool<typeof searchSchema, { text: string }> = { name: 'search_book', label: 'Search book evidence', description: 'Find relevant source passages in the scoped book using available lexical and optional semantic indices. Returns actual coverage and strategy. Relevant snippets do not prove a chapter was fully read; use range tools for comprehensive tasks.', parameters: searchSchema, executionMode: 'sequential', async execute(_id, params, signal) { hooks.assertLive?.(params.anchor); const value = await service.search(bookId, params.query, params.limit ?? 8, signal); hooks.assertLive?.(params.anchor); hooks.onSearch?.(value.results); return result({ ...value, results: value.results.map(hit => ({ ...hit, page: hit.pageIndex + 1, quote: hit.text })) }); } };
  return [...(hooks.includeSearch === false ? [] : [search]), outline, pages, section, plan, coverage, prepare];
}
