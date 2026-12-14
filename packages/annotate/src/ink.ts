import { getStroke } from 'perfect-freehand';
import type { Annotation, PdfSurface } from './model.js';
import { navigation } from './gestures.js';

/** x, y, normalized pressure and elapsed milliseconds. */
export type InkPoint = readonly [number, number, number, number];
export interface InkStroke {
  readonly kind: 'ink';
  readonly brush: 'pen' | 'marker';
  readonly color: string;
  readonly size: number;
  readonly points: readonly InkPoint[];
}
export interface PdfInk extends InkStroke {
  readonly format: 'pdf';
  readonly version: 1;
  readonly documentId: string;
  readonly page: number;
}
export type InkMark = Annotation<PdfInk> & { readonly layerId: string };
export interface InkOptions {
  strokes: readonly InkMark[];
  layerId: string;
  tool: 'pen' | 'marker' | 'eraser' | 'off';
  /** In auto mode the mouse remains available for text selection. */
  input?: 'auto' | 'pen-and-mouse';
  color: string;
  size: number;
  onStroke: (stroke: PdfInk, layerId: string) => void;
  onErase: (ids: string[]) => void;
  canWrite?: (page: number) => boolean;
  /** Controlled pinch zoom. Omit to allow native browser pinch. */
  zoom?: number;
  onZoom?: (zoom: number) => void;
  onSample?: (input: { type: string; pressure: number; count: number }) => void;
}

export function isPdfInk(value: unknown): value is PdfInk {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<PdfInk>;
  return v.kind === 'ink' && v.format === 'pdf' && v.version === 1 &&
    typeof v.documentId === 'string' && !!v.documentId && Number.isSafeInteger(v.page) && v.page! > 0 &&
    (v.brush === 'pen' || v.brush === 'marker') && typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color) &&
    typeof v.size === 'number' && v.size > 0 && v.size <= 256 &&
    Array.isArray(v.points) && v.points.length > 0 && v.points.every(p =>
      Array.isArray(p) && p.length === 4 && p.every(Number.isFinite) && p[2] >= 0 && p[2] <= 1 && p[3] >= 0);
}

/** Independent of the viewer. The same outline can be drawn on paper, SVG or canvas. */
export function inkOutline(stroke: InkStroke, complete = true) {
  return getStroke(stroke.points.map(([x,y,p]) => [x,y,p]), {
    size: stroke.size, thinning: stroke.brush === 'marker' ? 0 : .68,
    simulatePressure: false, smoothing: .52, streamline: .28, last: complete,
  });
}

function pathData(stroke: InkStroke, complete = true) {
  const outline = inkOutline(stroke, complete);
  if (!outline.length) return '';
  return 'M' + outline.map(([x,y]) => x.toFixed(2) + ',' + y.toFixed(2)).join('L') + 'Z';
}

function distance(p: InkPoint, a: InkPoint, b: InkPoint) {
  const dx = b[0]-a[0], dy = b[1]-a[1];
  const t = Math.max(0, Math.min(1, ((p[0]-a[0])*dx + (p[1]-a[1])*dy) / (dx*dx+dy*dy || 1)));
  return Math.hypot(p[0]-a[0]-t*dx, p[1]-a[1]-t*dy);
}

function side(a: InkPoint, b: InkPoint, p: InkPoint) {
  return (b[0]-a[0])*(p[1]-a[1]) - (b[1]-a[1])*(p[0]-a[0]);
}

// Test the swept eraser segment, including a fast movement across a thin line.
export function hitsInk(stroke: InkStroke, a: InkPoint, b: InkPoint, radius: number) {
  const r = radius + stroke.size / 2;
  const pts = stroke.points;
  for (let i = 0; i < pts.length; i++) {
    const c = pts[i], d = pts[i+1] ?? c;
    if (Math.max(c[0],d[0])+r < Math.min(a[0],b[0]) || Math.min(c[0],d[0])-r > Math.max(a[0],b[0]) ||
        Math.max(c[1],d[1])+r < Math.min(a[1],b[1]) || Math.min(c[1],d[1])-r > Math.max(a[1],b[1])) continue;
    if (side(a,b,c)*side(a,b,d) < 0 && side(c,d,a)*side(c,d,b) < 0) return true;
    if (distance(a,c,d) <= r || distance(b,c,d) <= r || distance(c,a,b) <= r || distance(d,a,b) <= r) return true;
  }
  return false;
}

const ns = 'http://www.w3.org/2000/svg';
const paths = new WeakMap<InkStroke,string>();

function style(path: SVGPathElement, stroke: InkStroke) {
  path.setAttribute('fill', stroke.color);
  path.setAttribute('opacity', stroke.brush === 'marker' ? '.38' : '1');
}

/** Use one instance per viewer. Keep mount stable when passing it as pageOverlay. */
export function createInkLayer() {
  let options: InkOptions | undefined;
  const pages = new Set<() => void>();
  let gestures: ReturnType<typeof navigation> | undefined;

  function mount(surface: PdfSurface) {
    const { element, scroller, documentId, page, width, height, transform } = surface;
    const nav = gestures ??= navigation(scroller, () => options);
    const doc = element.ownerDocument;
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('class', 'sla-ink');
    svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;mix-blend-mode:multiply';
    const group = doc.createElementNS(ns, 'g');
    group.setAttribute('transform', 'matrix(' + transform.join(' ') + ')');
    const live = doc.createElementNS(ns, 'path');
    group.append(live);
    svg.append(group);
    element.append(svg);
    const nodes = new Map<InkMark, SVGPathElement>();
    const events = new AbortController();
    const listener = { signal: events.signal, capture: true };
    let draw: {
      id: number; type: string; start: number; inverse: DOMMatrix; layerId: string;
      stroke: PdfInk; points: InkPoint[]; erase: boolean; erased: Set<string>;
    } | undefined;
    let frame = 0;

    function preview() {
      frame = 0;
      if (!draw) return;
      if (!draw.erase) live.setAttribute('d', pathData(draw.stroke, false));
      options?.onSample?.({ type: draw.type, pressure: draw.points.at(-1)![2], count: draw.points.length });
    }
    function sample(event: PointerEvent) {
      if (!draw) return;
      const { points, inverse } = draw;
      const last = points.at(-1);
      const x = inverse.a * event.clientX + inverse.c * event.clientY + inverse.e;
      const y = inverse.b * event.clientX + inverse.d * event.clientY + inverse.f;
      const p: InkPoint = [Math.round(x*100)/100, Math.round(y*100)/100,
        Math.round((event.pressure || last?.[2] || .5)*1000)/1000, Math.max(0, Math.round(event.timeStamp-draw.start))];
      if (last && last[0] === p[0] && last[1] === p[1]) return;
      points.push(p);
      if (draw.erase) {
        const radius = 8 * Math.hypot(inverse.a, inverse.b);
        for (const [mark, path] of nodes) {
          if (mark.layerId === draw.layerId && !draw.erased.has(mark.id) && hitsInk(mark.anchor, last ?? p, p, radius)) {
            draw.erased.add(mark.id);
            path.style.visibility = 'hidden';
          }
        }
      }
      if (!frame) frame = requestAnimationFrame(preview);
    }
    function finish(commit: boolean) {
      if (!draw) return;
      const result = draw;
      draw = undefined;
      cancelAnimationFrame(frame);
      frame = 0;
      live.removeAttribute('d');
      for (const path of nodes.values()) path.style.visibility = '';
      nav.end();
      if (element.hasPointerCapture(result.id)) element.releasePointerCapture(result.id);
      if (!commit || !options) return;
      if (!result.erase) options.onStroke(result.stroke, result.layerId);
      else if (result.erased.size) options.onErase([...result.erased]);
    }

    function refresh() {
      const active = options && options.tool !== 'off';
      if (!active || draw && draw.layerId !== options?.layerId) finish(false);
      nav.refresh();
      element.toggleAttribute('data-inking', !!active);
      const visible = new Set(options?.strokes.filter(m => m.anchor.page === page && m.anchor.documentId === documentId));
      for (const [mark, path] of nodes) if (!visible.has(mark)) { path.remove(); nodes.delete(mark); }
      for (const mark of visible) {
        if (nodes.has(mark)) continue;
        const path = doc.createElementNS(ns, 'path');
        path.dataset.inkId = mark.id;
        style(path, mark.anchor);
        if (!paths.has(mark.anchor)) paths.set(mark.anchor, pathData(mark.anchor));
        path.setAttribute('d', paths.get(mark.anchor)!);
        group.insertBefore(path, live);
        nodes.set(mark, path);
      }
    }

    element.addEventListener('pointerdown', e => {
      if (!options || options.tool === 'off' || options.canWrite?.(page) === false || draw || !e.isPrimary ||
          !(e.pointerType === 'pen' || e.pointerType === 'mouse' && options.input === 'pen-and-mouse' && e.button === 0)) return;
      const matrix = group.getScreenCTM();
      if (!matrix || !nav.begin()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      element.setPointerCapture(e.pointerId);
      const points: InkPoint[] = [];
      const erase = options.tool === 'eraser' || !!(e.buttons & 34) || e.button === 5;
      const stroke: PdfInk = {
        kind: 'ink', format: 'pdf', version: 1, page, documentId,
        brush: options.tool === 'marker' ? 'marker' : 'pen', color: options.color, size: options.size, points,
      };
      draw = { id: e.pointerId, type: e.pointerType, layerId: options.layerId, start: e.timeStamp,
        inverse: matrix.inverse(), stroke, points, erased: new Set(), erase };
      style(live, stroke);
      sample(e);
    }, listener);
    element.addEventListener('pointermove', e => {
      if (e.pointerId !== draw?.id) return;
      for (const point of e.getCoalescedEvents?.() ?? []) sample(point);
      sample(e);
    }, listener);
    element.addEventListener('pointerup', e => {
      if (e.pointerId !== draw?.id) return;
      sample(e);
      finish(true);
    }, listener);
    for (const type of ['lostpointercapture','pointercancel'] as const) {
      element.addEventListener(type, e => { if (draw?.id === e.pointerId) finish(false); }, listener);
    }
    element.addEventListener('click', e => {
      if (options?.tool !== 'off' && options && (options.input === 'pen-and-mouse' ||
          (e as PointerEvent).pointerType === 'pen')) e.stopImmediatePropagation();
    }, listener);
    element.addEventListener('contextmenu', e => {
      if (options && options.tool !== 'off') e.preventDefault();
    }, listener);
    window.addEventListener('blur', () => finish(false), listener);
    doc.addEventListener('keydown', e => { if (e.key === 'Escape') finish(false); }, listener);
    pages.add(refresh);
    refresh();
    return () => {
      finish(false);
      events.abort();
      svg.remove();
      element.removeAttribute('data-inking');
      pages.delete(refresh);
      if (!pages.size) { nav.destroy(); gestures = undefined; }
    };
  }

  return {
    mount,
    update(next: InkOptions) {
      options = next;
      for (const refresh of pages) refresh();
    },
  };
}
