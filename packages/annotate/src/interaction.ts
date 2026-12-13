import type { PageViewport } from 'pdfjs-dist';
import { displayRect, toPdfRect } from './geometry.js';
import { guideSelection } from './selection.js';
import { isPdfAnchor, type PdfAnchor, type PdfHighlight, type PdfRect, type PdfViewerOptions } from './model.js';

function position(mark: HTMLElement, rect: ReturnType<typeof displayRect>) {
  for (const [key, value] of Object.entries(rect)) mark.style.setProperty(key, value * 100 + '%');
}

export function bindPage(surface: HTMLElement, text: HTMLElement, view: PageViewport, initial: PdfViewerOptions) {
  const document = surface.ownerDocument;
  const overlay = document.createElement('div');
  overlay.className = 'sla-marks';
  overlay.ariaHidden = 'true';
  surface.append(overlay);
  const listeners = new AbortController();
  const { signal } = listeners;
  guideSelection(text, signal);
  const location = {
    format: 'pdf', version: 1, documentId: initial.documentId, page: initial.page ?? 1,
  } as const;
  let options = initial;
  let selected = false;
  let hits: Array<{ id: string; anchor: PdfAnchor; element: HTMLElement }> = [];

  function paint() {
    const marks = document.createDocumentFragment();
    hits = [];
    for (const { id, anchor } of options.annotations ?? []) {
      if (!isPdfAnchor(anchor) || anchor.documentId !== location.documentId || anchor.page !== location.page) continue;
      for (const rect of anchor.kind === 'box' ? [anchor.rect] : anchor.rects) {
        const mark = document.createElement('div');
        mark.className = 'sla-' + anchor.kind;
        mark.dataset.annotationId = id;
        mark.toggleAttribute('data-active', id === options.activeId);
        position(mark, displayRect(view, rect));
        marks.append(mark);
        hits.push({ id, anchor, element: mark });
      }
    }
    overlay.replaceChildren(marks);
  }

  // Only visit text nodes. A range spanning several runs can also return
  // their enclosing span rectangles, which would darken the highlight twice.
  function readSelection(): PdfHighlight | null {
    const selection = document.getSelection();
    if (options.tool === 'box' || !selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    if (!text.contains(range.commonAncestorContainer)) return null;
    const quote = selection.toString();
    if (!quote.trim()) return null;
    const bounds = surface.getBoundingClientRect();
    const rects: PdfRect[] = [];
    const walk = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    const part = document.createRange();
    for (let node: Node | null = walk.currentNode; node; node = walk.nextNode()) {
      if (node.nodeType !== Node.TEXT_NODE || !range.intersectsNode(node)) continue;
      part.selectNodeContents(node);
      if (node === range.startContainer) part.setStart(node, range.startOffset);
      if (node === range.endContainer) part.setEnd(node, range.endOffset);
      if (part.collapsed) continue;
      for (const r of part.getClientRects()) {
        const rect = toPdfRect(view, bounds, r.left, r.top, r.right, r.bottom);
        if (rect) rects.push(rect);
      }
    }
    return rects.length ? { ...location, kind: 'highlight', quote, rects } : null;
  }

  function selectionChanged() {
    if (!options.onSelectionChange) return;
    const candidate = readSelection();
    if (!selected && !candidate) return;
    selected = !!candidate;
    options.onSelectionChange(candidate);
  }
  document.addEventListener('selectionchange', selectionChanged, { signal });

  // Marks never intercept native text selection. Hit-test on a completed click.
  surface.addEventListener('click', event => {
    if (options.tool === 'box' || !options.onActivate || !document.getSelection()?.isCollapsed) return;
    for (let i = hits.length - 1; i >= 0; i--) {
      const { id, anchor, element } = hits[i];
      const r = element.getBoundingClientRect();
      if (event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom) {
        options.onActivate(id, anchor);
        return;
      }
    }
  }, { signal });

  const preview = document.createElement('div');
  preview.className = 'sla-box sla-preview';
  let drag: { id: number; x: number; y: number } | undefined;
  function cancel() {
    const id = drag?.id;
    drag = undefined;
    preview.remove();
    if (id !== undefined && surface.hasPointerCapture(id)) surface.releasePointerCapture(id);
  }
  function rectangle(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return null;
    return toPdfRect(view, surface.getBoundingClientRect(), drag.x, drag.y, event.clientX, event.clientY);
  }
  surface.addEventListener('pointerdown', event => {
    if (options.tool !== 'box' || drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    surface.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }, { signal });
  surface.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    const rect = rectangle(event);
    if (!rect) return preview.remove();
    position(preview, displayRect(view, rect));
    surface.append(preview);
  }, { signal });
  surface.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.id) return;
    const rect = rectangle(event);
    cancel();
    if (!rect) return;
    const dimensions = displayRect(view, rect);
    if (dimensions.width * surface.clientWidth < 3 || dimensions.height * surface.clientHeight < 3) return;
    options.onBox?.({ ...location, kind: 'box', rect });
  }, { signal });
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    surface.addEventListener(type, event => { if (drag?.id === event.pointerId) cancel(); }, { signal });
  }
  document.addEventListener('keydown', event => { if (event.key === 'Escape') cancel(); }, { signal });

  function update(next: PdfViewerOptions) {
    const previous = options;
    options = next;
    surface.dataset.tool = options.tool ?? 'select';
    if (previous.tool !== options.tool) {
      cancel();
      selectionChanged();
    }
    if (previous.annotations !== next.annotations || previous.activeId !== next.activeId) paint();
  }
  update(initial);
  paint();
  return {
    update,
    destroy(notify: boolean) {
      listeners.abort();
      cancel();
      if (notify && selected) options.onSelectionChange?.(null);
    },
  };
}
