import { validateReadingState } from '../../shared/reading-position';
import type { ReadingIndex, ReadingIndexDraft, ReadingNavigationInput, ReadingNavigationResult } from '../../shared/reading-index';

export interface ReadingIndexRepository {
  list(documentFingerprint: string): ReadingIndex[];
  putMany(drafts: ReadingIndexDraft[]): ReadingIndex[];
  remove(documentFingerprint: string, id: string): void;
}

/** Explicit tool semantics; no matching or rewriting of the user's wording. */
export class ReadingIndexService {
  constructor(readonly repository: ReadingIndexRepository) {}
  execute(input: ReadingNavigationInput): ReadingNavigationResult {
    if (!['navigate', 'index', 'index-and-navigate'].includes(input.action)) throw new Error('无效的导航操作');
    const origin = validateReadingState(input.origin), target = validateReadingState(input.target);
    if (origin.documentFingerprint !== target.documentFingerprint) throw new Error('阅读索引不能指向另一本书');
    if (origin.location?.kind !== target.location?.kind) throw new Error('阅读位置类型不匹配');
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 300) throw new Error('索引标题无效');
    if (input.quote !== undefined && (typeof input.quote !== 'string' || input.quote.length > 1000)) throw new Error('索引原文无效');
    const unit = origin.location?.kind === 'epub' ? '节' : '页';
    const ordinal = origin.location?.kind === 'epub' ? origin.location.spineIndex + 1 : origin.currentPage;
    const drafts: ReadingIndexDraft[] = [{
      documentFingerprint: origin.documentFingerprint, kind: 'return',
      title: '第 ' + ordinal + ' ' + unit + ' · 出发位置', position: origin
    }];
    if (input.action !== 'navigate') drafts.push({
      documentFingerprint: target.documentFingerprint, kind: 'reference',
      title: input.title.trim(), position: target, quote: input.quote
    });
    // The pair is committed atomically before the UI receives a navigation.
    const [savedOrigin, savedTarget] = this.repository.putMany(drafts);
    return {
      documentFingerprint: origin.documentFingerprint, action: input.action,
      origin: savedOrigin, target: savedTarget,
      destination: { position: target, title: input.title.trim(), quote: input.quote }
    };
  }
}
