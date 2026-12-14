import type { PageViewport, PDFDocumentProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import type { PdfPageState, PdfViewerOptions, PdfView } from './model.js';
import { bindPage } from './interaction.js';
import { toPdfRect } from './geometry.js';
import { pendingZoom } from './zoom.js';

type LivePage = {
  state: PdfPageState;
  surface: HTMLElement;
  canvas: HTMLCanvasElement;
  textWidth?: number;
  targetWidth: number;
  view?: PageViewport;
  rendering?: RenderTask;
  layer?: TextLayer;
  binding?: ReturnType<typeof bindPage>;
  detach?: () => void;
};

export function createPages(root: HTMLElement, pdf: PDFDocumentProxy, initial: PdfViewerOptions) {
  const doc = root.ownerDocument;
  let options = initial;
  const live = new Map<number, LivePage>();
  const ratios = new Map<number, number>();
  let slots: HTMLElement[] = [];
  let current = options.page ?? 1;
  let continuous = false;
  let width = 0;
  let frame = 0;
  let timer = 0;
  let disposed = false;
  const events = new AbortController();
  let reported: PdfPageState | undefined;

  function reportCurrent() {
    const state = live.get(current)?.state;
    if (!state || state === reported || disposed) return;
    reported = state;
    root.setAttribute('aria-busy', String(state.phase === 'rendering'));
    options.onLoadingChange?.(state);
  }

  function reportPage(item: LivePage) {
    const { state } = item;
    slot(state.page).toggleAttribute('data-refining', !!item.binding && state.phase === 'rendering');
    slot(state.page).setAttribute('aria-busy', String(state.phase === 'rendering'));
    if (current === state.page) reportCurrent();
    options.onPageStateChange?.(state);
  }

  function unload(n: number) {
    const item = live.get(n);
    if (!item) return;
    live.delete(n);
    slot(n).removeAttribute('data-refining');
    if (!disposed && item.state.phase === 'rendering') {
      options.onPageStateChange?.({ documentId: options.documentId, page: n, phase: 'cancelled' });
    }
    item.rendering?.cancel();
    item.layer?.cancel();
    item.detach?.();
    item.binding?.destroy(!disposed);
    item.canvas.width = item.canvas.height = 0;
    item.surface.remove();
  }

  function snapshot(): PdfView {
    const visible: PdfView['visible'] = [];
    const clip = root.getBoundingClientRect();
    let left = Math.max(clip.left, 0), top = Math.max(clip.top, 0);
    let right = Math.min(clip.right, window.innerWidth), bottom = Math.min(clip.bottom, window.innerHeight);
    for (let el = root.parentElement; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (style.overflowX !== 'visible') { left = Math.max(left, r.left); right = Math.min(right, r.right); }
      if (style.overflowY !== 'visible') { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
    }
    for (const [page, item] of live) {
      if (!item.binding || !item.view || right <= left || bottom <= top) continue;
      const bounds = item.surface.getBoundingClientRect();
      const rect = toPdfRect(item.view, bounds, left, top, right, bottom);
      if (!rect) continue;
      const runs = Array.from(item.surface.querySelectorAll('.sla-text span')).filter(span => {
        const r = span.getBoundingClientRect();
        return r.bottom > top && r.top < bottom && r.right > left && r.left < right;
      });
      const text = runs.map(span => span.textContent).join(' ').replace(/\s+/g, ' ').trim();
      visible.push({ page, rect, text, top: Math.max(0, (top - bounds.top) / bounds.height),
        bottom: Math.min(1, (bottom - bounds.top) / bounds.height) });
    }
    visible.sort((a,b) => a.page - b.page);
    return { documentId: options.documentId, page: current, mode: continuous ? 'continuous' : 'single',
      zoom: options.zoom ?? 1, visible };
  }

  function notifyView() {
    if (!options.onViewChange || disposed) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => options.onViewChange?.(snapshot()), 100);
  }

  function slot(n: number) { return slots[continuous ? n - 1 : 0]; }

  function attach(item: LivePage, page: number) {
    item.detach?.();
    const { width, height, transform } = item.view!;
    item.detach = options.pageOverlay?.({
      element: item.surface, scroller: root, documentId: options.documentId, page, width, height, transform,
    });
  }

  function render(n: number) {
    const old = live.get(n);
    const desiredWidth = width * (options.zoom ?? 1);
    if (old && old.targetWidth === desiredWidth) return;
    // Keep the last complete bitmap, selectable text and vectors on screen until
    // the replacement bitmap is ready. A newer zoom invalidates the pending task.
    if (old?.state.phase === 'rendering') {
      old.rendering?.cancel();
      options.onPageStateChange?.({ documentId: options.documentId, page: n, phase: 'cancelled' });
    }
    const surface = old?.surface ?? doc.createElement('div');
    const canvas = doc.createElement('canvas');
    const documentId = options.documentId;
    const item: LivePage = { ...old, surface, canvas: old?.canvas ?? canvas, rendering: undefined, targetWidth: desiredWidth,
      state: { documentId, page: n, phase: 'rendering' } };
    live.set(n, item);
    const target = slot(n);
    reportPage(item);
    void Promise.all([pdf.getPage(n), import('pdfjs-dist')]).then(async ([proxy, engine]) => {
      if (live.get(n) !== item) return;
      const scale = desiredWidth / proxy.getViewport({ scale: 1 }).width;
      const view = item.view = proxy.getViewport({ scale });
      ratios.set(n, view.height / view.width);
      // If an earlier page has a different aspect ratio, keep the visible page stationary.
      const before = target.offsetHeight;
      target.style.height = view.height + 'px';
      if (continuous && n < current) root.scrollTop += target.offsetHeight - before;
      surface.className = 'sla-page';
      surface.dataset.pageNumber = String(n);
      surface.setAttribute('role', 'group');
      surface.setAttribute('aria-label', 'Page ' + n + ' of ' + pdf.numPages);
      const text = surface.querySelector<HTMLElement>('.sla-text') ?? doc.createElement('div');
      if (old) {
        item.binding!.update({ ...options, page: n });
        attach(item, n);
      } else {
        item.textWidth = view.width;
        text.className = 'sla-text';
        text.style.setProperty('--total-scale-factor', String(scale * view.userUnit));
        surface.append(canvas, text);
        target.replaceChildren(surface);
        item.layer = new engine.TextLayer({ container: text, viewport: view, textContentSource: proxy.streamTextContent() });
      }
      canvas.ariaHidden = 'true';
      const ratio = Math.min(window.devicePixelRatio || 1, 8192 / Math.max(view.width, view.height),
        Math.sqrt(16_000_000 / (view.width * view.height)));
      canvas.width = Math.max(1, Math.floor(view.width * ratio));
      canvas.height = Math.max(1, Math.floor(view.height * ratio));
      item.rendering = proxy.render({ canvas, viewport: view,
        transform: [canvas.width / view.width, 0, 0, canvas.height / view.height, 0, 0] });
      await Promise.all([item.rendering.promise, item.layer?.render()]);
      if (live.get(n) !== item) return;
      item.rendering = item.layer = undefined;
      if (old) {
        old.canvas.replaceWith(canvas);
        old.canvas.width = old.canvas.height = 0;
        item.canvas = canvas;
      } else {
        item.binding = bindPage(surface, text, view, { ...options, page: n });
        attach(item, n);
      }
      item.state = { documentId, page: n, phase: 'ready' };
      reportPage(item);
      options.onPageReady?.(n);
      notifyView();
      if (continuous) schedule();
    }).catch(cause => {
      if (live.get(n) !== item) return;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      if (!old) target.textContent = 'Unable to display page ' + n + '.';
      item.state = { documentId, page: n, phase: 'error', error };
      reportPage(item);
      options.onError?.(error);
    });
  }

  function at(y: number) {
    let lo = 0, hi = slots.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (slots[mid].offsetTop <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  function refresh() {
    if (!continuous || !slots.length || !width) return;
    const y = root.scrollTop;
    const height = root.clientHeight;
    const first = Math.max(1, at(y) - 1);
    const last = Math.min(slots.length, at(y + height) + 1);
    const atEnd = y > 0 && y + height >= root.scrollHeight - 1;
    const page = atEnd ? slots.length : at(y + Math.min(height * .33, 200));
    const changed = page !== current;
    current = page;
    for (const n of live.keys()) if (n < first || n > last) unload(n);
    render(current);
    for (let n = first; n <= last; n++) render(n);
    reportCurrent();
    if (changed) options.onPageChange?.(page, { documentId: options.documentId, reason: 'scroll' });
  }

  function schedule() {
    if (disposed || frame || !continuous) return;
    frame = requestAnimationFrame(() => { frame = 0; refresh(); });
  }

  function layout(n: number, fraction = 0) {
    const zoom = options.zoom ?? 1;
    const valid = Number.isFinite(zoom) && zoom > 0 && Number.isSafeInteger(n) && n > 0 && n <= pdf.numPages;
    const keep = valid && root.clientWidth && slots.length && continuous === (options.mode === 'continuous')
      && (continuous || current === n);
    for (const [index, item] of live) if (!keep || !item.binding) unload(index);
    if (!keep) {
      slots = [];
      root.replaceChildren();
    }
    current = n;
    continuous = options.mode === 'continuous';
    root.dataset.mode = continuous ? 'continuous' : 'single';
    width = root.clientWidth;
    if (!width) return;
    if (!valid) {
      root.setAttribute('aria-busy', 'false');
      const error = new RangeError('Invalid PDF page or zoom');
      options.onLoadingChange?.({ documentId: options.documentId, page: n, phase: 'error', error });
      options.onError?.(error);
      return;
    }
    const fragment = doc.createDocumentFragment();
    const estimate = ratios.get(n) ?? ratios.get(1) ?? 1.414;
    for (let i = 0; i < (continuous ? pdf.numPages : 1); i++) {
      const target = slots[i] ?? doc.createElement('div');
      target.className = 'sla-slot';
      target.style.width = width * zoom + 'px';
      target.style.height = width * zoom * (ratios.get(continuous ? i + 1 : n) ?? estimate) + 'px';
      if (!slots[i]) {
        fragment.append(target);
        slots.push(target);
      }
    }
    root.append(fragment);
    // The surface and its bitmap fill the resized slot immediately. Scale the
    // existing text at the same time, before waiting for PDF.js or a new frame.
    for (const item of live.values()) {
      const text = item.surface.querySelector<HTMLElement>('.sla-text');
      if (text && item.textWidth) text.style.scale = String(width * zoom / item.textWidth);
    }
    if (!pendingZoom.get(root)?.(zoom)) {
      root.scrollTop = slot(n).offsetTop + fraction * slot(n).offsetHeight;
    }
    if (continuous) refresh();
    else render(n);
    notifyView();
  }

  function fraction() {
    const target = slot(current);
    return target?.offsetHeight ? (root.scrollTop - target.offsetTop) / target.offsetHeight : 0;
  }

  const resize = new ResizeObserver(() => {
    if (disposed) return;
    if (width !== root.clientWidth) layout(current, fraction());
    else schedule();
    notifyView();
  });
  resize.observe(root);
  root.addEventListener('scroll', schedule, { signal: events.signal });
  window.addEventListener('scroll', notifyView, { capture: true, signal: events.signal });
  window.addEventListener('resize', notifyView, { signal: events.signal });
  layout(current);
  if (slots.length) options.onPageChange?.(current, { documentId: options.documentId, reason: 'open' });
  return {
    snapshot,
    update(next: PdfViewerOptions) {
      const previous = options;
      options = next;
      const requested = next.page ?? 1;
      const navigate = previous.page !== next.page && requested !== current;
      if (previous.mode !== next.mode || previous.zoom !== next.zoom || (navigate && (!continuous || !slot(requested)))) {
        layout(navigate ? requested : current, navigate ? 0 : fraction());
      } else {
        for (const [page, item] of live) {
          item.binding?.update({ ...next, page });
          if (item.binding && next.pageOverlay !== previous.pageOverlay) attach(item, page);
        }
        if (navigate) {
          current = requested;
          root.scrollTop = slot(requested).offsetTop;
          refresh();
          notifyView();
        }
      }
      if (navigate && slots.length) options.onPageChange?.(current, { documentId: next.documentId, reason: 'navigate' });
      if (next.onViewChange && !previous.onViewChange) notifyView();
    },
    destroy() {
      disposed = true;
      events.abort();
      resize.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      for (const n of live.keys()) unload(n);
      root.replaceChildren();
    },
  };
}
