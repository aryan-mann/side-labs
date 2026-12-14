/** A host owns the id, comment body, and any additional fields. */
export interface Annotation<Anchor, Comment = unknown, Metadata = unknown> {
  readonly id: string;
  readonly anchor: Anchor;
  readonly comment?: Comment;
  readonly layerId?: string;
  readonly metadata?: Metadata;
}

/** Unrotated PDF user space, including the page crop origin. */
export type PdfRect = readonly [xMin: number, yMin: number, xMax: number, yMax: number];

interface PdfLocation {
  readonly format: 'pdf';
  readonly version: 1;
  readonly documentId: string;
  /** One-based. */
  readonly page: number;
}

export interface PdfHighlight extends PdfLocation {
  readonly kind: 'highlight';
  readonly quote: string;
  readonly rects: readonly PdfRect[];
}

export interface PdfBox extends PdfLocation {
  readonly kind: 'box';
  readonly rect: PdfRect;
}

export type PdfAnchor = PdfHighlight | PdfBox;
export type PdfAnnotation<Comment = unknown> = Annotation<PdfAnchor, Comment>;

function isRect(value: unknown): value is PdfRect {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite)
    && value[0] < value[2] && value[1] < value[3];
}

/** Validate the location payload after loading JSON from a host store. */
export function isPdfAnchor(value: unknown): value is PdfAnchor {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<PdfAnchor>;
  if (v.format !== 'pdf' || v.version !== 1 || typeof v.documentId !== 'string' || !v.documentId ||
      !Number.isSafeInteger(v.page) || Number(v.page) < 1) return false;
  if (v.kind === 'box') return isRect(v.rect);
  return v.kind === 'highlight' && typeof v.quote === 'string' && !!v.quote.trim()
    && Array.isArray(v.rects) && v.rects.length > 0 && v.rects.every(isRect);
}

export type PdfSource = string | Uint8Array | Blob;

export interface PdfSection {
  title: string;
  page: number;
  /** Fraction from the top of the displayed page. */
  top: number;
  depth: number;
  source: 'bookmark' | 'detected';
}

export type PdfMode = 'single' | 'continuous';
/** Mount one overlay per rendered page. Return cleanup for virtualization and zoom. */
export interface PdfSurface {
  element: HTMLElement;
  scroller: HTMLElement;
  documentId: string;
  page: number;
  width: number;
  height: number;
  /** PDF user space to displayed page coordinates, including crop and rotation. */
  transform: readonly number[];
}
export type PdfPageOverlay = (surface: PdfSurface) => () => void;
export type PdfPageState = { documentId: string; page: number } & (
  | { phase: 'rendering' }
  | { phase: 'ready' }
  | { phase: 'error'; error: Error }
);
export type PdfPageStateEvent = PdfPageState
  | { documentId: string; page: number; phase: 'cancelled' };
export type PdfLoadingState = PdfPageState
  | { documentId: string; page: null; phase: 'loading'; loaded: number; total: number | null }
  | { documentId: string; page: null; phase: 'error'; error: Error };

export type PdfPageEvent = { documentId: string; reason: 'open' | 'navigate' | 'scroll' };
export interface PdfView {
  documentId: string;
  mode: PdfMode;
  page: number;
  zoom: number;
  /** Intersecting pages in order, with page-space bounds and text from intersecting runs. */
  visible: { page: number; rect: PdfRect; top: number; bottom: number; text: string }[];
}

export interface PdfViewerOptions {
  /** Stable, host-assigned identifier for the exact version of this file. */
  documentId: string;
  source: PdfSource;
  /** Defaults to page 1. */
  page?: number;
  /** Defaults to a single page. Continuous mode owns a vertical scroll viewport. */
  mode?: PdfMode;
  pageOverlay?: PdfPageOverlay;
  onPageChange?: (page: number, event: PdfPageEvent) => void;
  /** Opt-in local snapshot after scrolling or rendering settles. */
  onViewChange?: (view: PdfView) => void;
  onOutline?: (sections: PdfSection[]) => void;
  /** Opt in to scanning short documents without usable internal bookmarks. */
  detectHeadings?: boolean;
  /** Multiple of fit-to-container width. */
  zoom?: number;
  tool?: 'select' | 'box';
  annotations?: readonly PdfAnnotation[];
  activeId?: string | null;
  /** Document progress followed by the current page's state. Excludes background work. */
  onLoadingChange?: (state: PdfLoadingState) => void;
  /** Per-render lifecycle, including adjacent pages and superseded renders. */
  onPageStateChange?: (state: PdfPageStateEvent) => void;
  onLoad?: (pageCount: number) => void;
  onPageReady?: (page: number) => void;
  onError?: (error: Error) => void;
  /** Transient selection, including changes from keyboard or touch selection handles. */
  onSelectionChange?: (candidate: PdfHighlight | null) => void;
  onBox?: (anchor: PdfBox) => void;
  onActivate?: (id: string, anchor: PdfAnchor) => void;
}
