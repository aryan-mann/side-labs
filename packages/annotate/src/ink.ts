import { getStroke } from 'perfect-freehand';
import type { Annotation, PdfSurface } from './model.js';
import { navigation } from './gestures.js';
import { splitInk } from './cut.js';
import { createLasso } from './lasso.js';
export { splitInk };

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
  tool: 'pen' | 'marker' | 'eraser' | 'select' | 'off';
  /** Controlled selection of ink on the active layer. */
  selectedIds?: readonly string[];
  onSelectionChange?: (ids: string[]) => void;
  /** One batch per completed move, proportional resize or rotation. */
  onTransform?: (changes: { id: string; anchor: PdfInk }[]) => void;
  /** In auto mode the mouse remains available for text selection. */
  input?: 'auto' | 'pen-and-mouse';
  color: string;
  size: number;
  onStroke: (stroke: PdfInk, layerId: string) => void;
  onErase: (ids: string[]) => void;
  /** Supply to cut strokes instead of erasing them whole. One batch per gesture. */
  onPartialErase?: (changes: { id: string; fragments: PdfInk[] }[]) => void;
  /** Screen pixels, independent of page zoom. */
  eraserRadius?: number;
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
  // Freehand skips samples within three units of the tip. Work in finer
  // units so those samples still shape the curve, even on a zoomed page.
  const scale = 8;
  const outline = getStroke(stroke.points.map(([x,y,p]) => [x*scale,y*scale,p]), {
    size: stroke.size * scale, thinning: stroke.brush === 'marker' ? 0 : .68,
    simulatePressure: false, smoothing: .38, streamline: .14, last: complete,
  });
  for (const point of outline) { point[0] /= scale; point[1] /= scale; }
  return outline;
}

function pathData(stroke: InkStroke) {
  const outline = inkOutline(stroke);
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
const bounds = new WeakMap<InkStroke, { left: number; top: number; right: number; bottom: number }>();

// Skip distant handwriting before testing individual segments on every pen sample.
function strokeBounds(stroke: InkStroke) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x,y] of stroke.points) {
    left = Math.min(left,x); top = Math.min(top,y);
    right = Math.max(right,x); bottom = Math.max(bottom,y);
  }
  const r = stroke.size / 2;
  return { left: left-r, top: top-r, right: right+r, bottom: bottom+r };
}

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
    const cursor = doc.createElementNS(ns, 'circle');
    cursor.setAttribute('vector-effect', 'non-scaling-stroke');
    cursor.setAttribute('stroke', '#485363');
    cursor.setAttribute('fill', '#8796ab30');
    group.append(live, cursor);
    svg.append(group);
    element.append(svg);
    const nodes = new Map<InkMark, SVGPathElement>();
    const lasso = createLasso(svg, surface, nodes, hitsInk);
    const events = new AbortController();
    const listener = { signal: events.signal, capture: true };
    let draw: {
      id: number; type: string; start: number; inverse: DOMMatrix; layerId: string;
      stroke: PdfInk; points: InkPoint[]; erase: boolean; erased: Set<string>; select: boolean;
      partial: boolean; radius: number; cuts: Map<InkMark, PdfInk[]>; dirty: Set<InkMark>;
    } | undefined;
    let frame = 0;

    function preview() {
      frame = 0;
      if (!draw) return;
      if (draw.select) return lasso.preview(draw.points);
      // Always include the current tip, with the same geometry as the saved line.
      if (!draw.erase) live.setAttribute('d', pathData(draw.stroke));
      else {
        const [x,y] = draw.points.at(-1)!;
        cursor.setAttribute('cx', String(x));
        cursor.setAttribute('cy', String(y));
        cursor.setAttribute('r', String(draw.radius));
        for (const mark of draw.dirty) {
          nodes.get(mark)?.setAttribute('d', draw.cuts.get(mark)!.map(pathData).join(' '));
        }
        draw.dirty.clear();
      }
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
        const { radius, cuts } = draw;
        const from = last ?? p;
        const left = Math.min(from[0],p[0])-radius, right = Math.max(from[0],p[0])+radius;
        const top = Math.min(from[1],p[1])-radius, bottom = Math.max(from[1],p[1])+radius;
        for (const [mark, path] of nodes) {
          if (mark.layerId !== draw.layerId || draw.erased.has(mark.id)) continue;
          const box = bounds.get(mark.anchor)!;
          if (box.left > right || box.right < left || box.top > bottom || box.bottom < top) continue;
          if (draw.partial) {
            const before = cuts.get(mark) ?? [mark.anchor];
            const after = before.flatMap(s => splitInk(s, from, p, radius));
            if (after.length === before.length && after.every((s,i) => s === before[i])) continue;
            cuts.set(mark, after);
            draw.dirty.add(mark);
          } else if (hitsInk(mark.anchor, from, p, radius)) {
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
      cursor.removeAttribute('r');
      for (const mark of result.cuts.keys()) nodes.get(mark)?.setAttribute('d', paths.get(mark.anchor)!);
      for (const path of nodes.values()) path.style.visibility = '';
      nav.end();
      if (element.hasPointerCapture(result.id)) element.releasePointerCapture(result.id);
      if (result.select) return lasso.finish(result.points, commit ? options : undefined);
      if (!commit || !options) return;
      if (!result.erase) options.onStroke(result.stroke, result.layerId);
      else if (result.cuts.size) options.onPartialErase?.(
        Array.from(result.cuts, ([mark, fragments]) => ({ id: mark.id, fragments })));
      else if (result.erased.size) options.onErase([...result.erased]);
    }

    function refresh() {
      const active = options && options.tool !== 'off';
      if (!active || draw && (draw.layerId !== options?.layerId || draw.select && options?.tool !== 'select')) finish(false);
      nav.refresh();
      element.toggleAttribute('data-inking', !!active);
      element.toggleAttribute('data-lasso', options?.tool === 'select');
      const visible = new Set(options?.strokes.filter(m => m.anchor.page === page && m.anchor.documentId === documentId));
      for (const [mark, path] of nodes) if (!visible.has(mark)) { path.remove(); nodes.delete(mark); }
      let previous: SVGPathElement | undefined;
      for (const mark of visible) {
        const existing = nodes.get(mark);
        if (existing) { previous = existing; continue; }
        const path = doc.createElementNS(ns, 'path');
        path.dataset.inkId = mark.id;
        style(path, mark.anchor);
        if (!paths.has(mark.anchor)) {
          paths.set(mark.anchor, pathData(mark.anchor));
          bounds.set(mark.anchor, strokeBounds(mark.anchor));
        }
        path.setAttribute('d', paths.get(mark.anchor)!);
        // Replacing a transformed stroke must preserve its stacking order.
        group.insertBefore(path, previous ? previous.nextSibling : group.firstChild);
        previous = path;
        nodes.set(mark, path);
      }
      lasso.refresh(options);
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
      const inverse = matrix.inverse();
      draw = { id: e.pointerId, type: e.pointerType, layerId: options.layerId, start: e.timeStamp,
        inverse, stroke, points, erased: new Set(), erase, select: !erase && options.tool === 'select',
        radius: (options.eraserRadius ?? 8) * Math.hypot(inverse.a, inverse.b),
        partial: !!options.onPartialErase, cuts: new Map(), dirty: new Set() };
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
    doc.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (draw) finish(false);
      else if (lasso.hasSelection()) options?.onSelectionChange?.([]);
    }, listener);
    pages.add(refresh);
    refresh();
    return () => {
      finish(false);
      events.abort();
      svg.remove();
      element.removeAttribute('data-inking');
      element.removeAttribute('data-lasso');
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
