export type DocumentKind = 'pdf' | 'epub';

export type PdfLocation = {
  kind: 'pdf';
  pageIndex: number;
  pageOffset?: number;
};

export type EpubLocation = {
  kind: 'epub';
  spineIndex: number;
  href: string;
  cfi?: string;
  progression: number;
};

export type ReadingLocation = PdfLocation | EpubLocation;

export type DocumentMetadata = {
  title?: string;
  author?: string;
  language?: string;
  publisher?: string;
};
