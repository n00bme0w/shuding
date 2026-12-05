import type { ReadingState } from './models';

export type ReadingIndex = {
  id: string;
  documentFingerprint: string;
  title: string;
  kind: 'return' | 'reference';
  position: ReadingState;
  quote?: string;
  createdAt: string;
  updatedAt: string;
};
export type ReadingIndexDraft = Omit<ReadingIndex, 'id' | 'createdAt' | 'updatedAt'>;
export type ReadingNavigationAction = 'navigate' | 'index' | 'index-and-navigate';
export type ReadingNavigationInput = {
  action: ReadingNavigationAction;
  origin: ReadingState;
  target: ReadingState;
  title: string;
  quote?: string;
};
export type ReadingNavigationResult = {
  documentFingerprint: string;
  action: ReadingNavigationAction;
  origin: ReadingIndex;
  target?: ReadingIndex;
  destination: { position: ReadingState; title: string; quote?: string };
};
