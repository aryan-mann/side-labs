import type { PDFDocumentLoadingTask } from 'pdfjs-dist';
import type { PdfViewerOptions, PdfView } from './model.js';
import { createPages } from './pages.js';
import { readOutline } from './outline.js';

export interface PdfViewerHandle {
  update(options: PdfViewerOptions): void;
  getView(): PdfView | null;
  destroy(): void;
}

export function mountPdfViewer(host: HTMLElement, initial: PdfViewerOptions): PdfViewerHandle {
  const root = host.ownerDocument.createElement('div');
  root.className = 'sla-viewer';
  host.append(root);
  let options = initial;
  let disposed = false;
  let fileGeneration = 0;
  let loading: PDFDocumentLoadingTask | undefined;
  let pages: ReturnType<typeof createPages> | undefined;

  function closeFile() {
    fileGeneration++;
    pages?.destroy();
    pages = undefined;
    const task = loading;
    loading = undefined;
    if (task) void task.destroy().catch(() => { /* The old worker may already be gone. */ });
  }

  async function load() {
    closeFile();
    const generation = fileGeneration;
    const stale = () => generation !== fileGeneration;
    root.replaceChildren();
    root.setAttribute('aria-busy', 'true');
    const { source, documentId } = options;
    let opening = true;
    function progress(loaded: number, size?: number) {
      if (!opening || stale()) return;
      const total = size && Number.isFinite(size) && size >= loaded ? size : null;
      options.onLoadingChange?.({ documentId, page: null, phase: 'loading', loaded, total });
    }
    try {
      progress(0, typeof source === 'string' ? undefined : source instanceof Uint8Array ? source.byteLength : source.size);
      if (!documentId) throw new TypeError('Missing PDF documentId');
      const engine = await import('pdfjs-dist');
      if (stale()) return;
      // Never transfer host-owned bytes to the PDF worker.
      const input = typeof source === 'string' ? { url: source } : {
        data: source instanceof Uint8Array ? new Uint8Array(source) : new Uint8Array(await source.arrayBuffer()),
      };
      if (stale()) return;
      loading = engine.getDocument(input);
      loading.onProgress = ({ loaded, total }: { loaded: number; total?: number }) => {
        progress(loaded, total);
      };
      const result = await loading.promise;
      opening = false;
      if (stale()) return;
      options.onLoad?.(result.numPages);
      if (stale()) return;
      pages = createPages(root, result, options);
      if (options.onOutline) {
        const sections = await readOutline(result, !!options.detectHeadings, stale).catch(() => []);
        if (!stale()) options.onOutline?.(sections);
      }
    } catch (cause) {
      opening = false;
      if (stale()) return;
      root.setAttribute('aria-busy', 'false');
      root.textContent = 'Unable to display PDF.';
      const error = cause instanceof Error ? cause : new Error(String(cause));
      options.onLoadingChange?.({ documentId, page: null, phase: 'error', error });
      options.onError?.(error);
    }
  }
  void load();
  return {
    update(next) {
      if (disposed) return;
      const previous = options;
      options = next;
      if (previous.source !== next.source || previous.documentId !== next.documentId) void load();
      else pages?.update(next);
    },
    getView() { return pages?.snapshot() ?? null; },
    destroy() {
      if (disposed) return;
      disposed = true;
      closeFile();
      root.remove();
    },
  };
}
