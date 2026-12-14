import type { InkMark, InkOptions, InkPoint, InkStroke } from './ink.js';
import type { PdfSurface } from './model.js';

type Point = { x: number; y: number };
type Frame = {
  marks: InkMark[];
  corners: Point[];
  center: Point;
  rotate: Point;
  outline: SVGGElement;
};

function inside(x: number, y: number, loop: readonly InkPoint[]) {
  let hit = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [ax,ay] = loop[i], [bx,by] = loop[j];
    if ((ay > y) !== (by > y) && x < ax + (y-ay)*(bx-ax)/(by-ay)) hit = !hit;
  }
  return hit;
}

// Weight by distance, not the sample rate. A long crossing line shouldn't
// be selected just because the pen slowed down inside the loop.
function enclosed(stroke: InkStroke, contains: (x: number, y: number) => boolean, step: number) {
  const pts = stroke.points;
  let length = 0, covered = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x,y] = pts[i-1], dx = pts[i][0]-x, dy = pts[i][1]-y;
    const span = Math.hypot(dx,dy);
    length += span;
    const count = Math.min(1024, Math.max(1, Math.ceil(span/step)));
    for (let k = 0; k < count; k++) {
      const t = (k+.5)/count;
      if (contains(x+dx*t,y+dy*t)) covered += span/count;
    }
  }
  return length ? covered >= length/2 : contains(pts[0][0],pts[0][1]);
}

function matrix(m: DOMMatrix) {
  return 'matrix(' + [m.a,m.b,m.c,m.d,m.e,m.f].join(' ') + ')';
}

// Keep the controls upright in viewport units, even for rotated PDF pages.
// The temporary transform is applied to paths only. Bake it into the samples
// once on release, preserving each stroke's identity, pressure and timing.
export function createLasso(svg: SVGSVGElement, surface: PdfSurface, nodes: Map<InkMark,SVGPathElement>,
  tapHit: (stroke: InkStroke, a: InkPoint, b: InkPoint, radius: number) => boolean) {
  const { width, height } = surface;
  const view = new DOMMatrix([...surface.transform]);
  const inverse = view.inverse();
  const unit = Math.hypot(inverse.a,inverse.b);
  const display = ([x,y]: InkPoint) => view.transformPoint({ x,y });
  let frame: Frame | undefined;
  function shape<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string,number|string>, parent: SVGElement = svg) {
    const node = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,String(value));
    parent.append(node);
    return node;
  }
  const blue = '#2563eb';
  const loop = shape('polygon', { stroke:blue, 'stroke-width':1.5, 'stroke-dasharray':'5 4', fill:'#2563eb12', 'fill-rule':'evenodd' });

  function refresh(options?: InkOptions) {
    const ids = new Set(options?.tool === 'select' ? options.selectedIds : []);
    const marks = ids.size ? [...nodes.keys()].filter(m => m.layerId === options?.layerId && ids.has(m.id)) : [];
    if (frame && marks.length === frame.marks.length && marks.every((m,i) => m === frame!.marks[i])) return;
    frame?.outline.remove();
    frame = undefined;
    if (!marks.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const mark of marks) {
      const box = nodes.get(mark)!.getBBox();
      const a = view.transformPoint(box), b = view.transformPoint({ x:box.x+box.width, y:box.y+box.height });
      x0 = Math.min(x0,a.x,b.x); x1 = Math.max(x1,a.x,b.x);
      y0 = Math.min(y0,a.y,b.y); y1 = Math.max(y1,a.y,b.y);
    }
    const center = { x:(x0+x1)/2, y:(y0+y1)/2 };
    const w = Math.max(22,(x1-x0)/2+8), h = Math.max(22,(y1-y0)/2+8);
    const left = center.x-w, top = center.y-h, right = center.x+w, bottom = center.y+h;
    const corners = [{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}];
    const visibleTop = surface.scroller.getBoundingClientRect().top - svg.getBoundingClientRect().top;
    const side = top > Math.max(0,visibleTop)+46 || bottom+46 > height ? -1 : 1;
    const edge = center.y+side*h;
    const rotate = { x:center.x, y:edge+side*33 };
    const outline = shape('g', { 'data-ink-selection':marks.length, stroke:blue, 'stroke-width':1.5, fill:'white' });
    shape('rect',{x:left,y:top,width:2*w,height:2*h,rx:3,fill:'#2563eb0c'},outline);
    for (const [i,p] of corners.entries()) shape('circle',{cx:p.x,cy:p.y,r:5,'data-resize':i},outline);
    shape('line',{x1:center.x,x2:center.x,y1:edge,y2:rotate.y},outline);
    const knob = shape('g',{transform:'translate('+rotate.x+' '+rotate.y+')','data-rotate':''},outline);
    shape('circle',{r:11,fill:blue},knob);
    shape('path',{d:'M5 0a5 5 0 1 1-2-4L5-2M5-6v4H1',stroke:'white',fill:'none','stroke-linecap':'round'},knob);
    frame = { marks, corners, center, rotate, outline };
  }

  function transform(first: Point, last: Point) {
    if (!frame) return;
    const { corners, center, rotate, marks } = frame;
    const near = (p: Point) => Math.hypot(p.x-first.x,p.y-first.y) <= 16;
    const corner = corners.findIndex(near);
    let change: DOMMatrix;
    if (near(rotate)) {
      const angle = (p: Point) => Math.atan2(p.y-center.y,p.x-center.x);
      const degrees = (angle(last)-angle(first))*180/Math.PI;
      change = new DOMMatrix().translate(center.x,center.y).rotate(degrees).translate(-center.x,-center.y);
    } else if (corner !== -1) {
      const pivot = corners[(corner+2)%4];
      const dx = first.x-pivot.x, dy = first.y-pivot.y;
      const scale = ((last.x-pivot.x)*dx+(last.y-pivot.y)*dy)/(dx*dx+dy*dy);
      const max = Math.min(width/(corners[2].x-corners[0].x), height/(corners[2].y-corners[0].y),
        marks.reduce((limit,m) => Math.min(limit,256/m.anchor.size),Infinity));
      change = new DOMMatrix().translate(pivot.x,pivot.y).scale(Math.max(.05,Math.min(scale,max))).translate(-pivot.x,-pivot.y);
    } else {
      if (first.x < corners[0].x || first.x > corners[2].x || first.y < corners[0].y || first.y > corners[2].y) return;
      change = new DOMMatrix().translate(last.x-first.x,last.y-first.y);
    }
    // Keep a drag ending outside the page from losing the selection.
    const box = corners.map(p => change.transformPoint(p));
    const fit = (values: number[], limit: number) => {
      const lo = Math.min(...values), hi = Math.max(...values);
      return hi-lo > limit ? (limit-lo-hi)/2 : Math.max(-lo,Math.min(0,limit-hi));
    };
    change.e += fit(box.map(p => p.x),width);
    change.f += fit(box.map(p => p.y),height);
    return change;
  }

  function preview(points: InkPoint[]) {
    const change = transform(display(points[0]),display(points.at(-1)!));
    if (frame && change) {
      const pdf = matrix(inverse.multiply(change).multiply(view));
      for (const mark of frame.marks) nodes.get(mark)?.setAttribute('transform',pdf);
      frame.outline.setAttribute('transform',matrix(change));
    } else {
      loop.setAttribute('points',points.map(p => { const {x,y} = display(p); return x+','+y; }).join(' '));
    }
  }

  function finish(points: InkPoint[], options?: InkOptions) {
    loop.removeAttribute('points');
    frame?.outline.removeAttribute('transform');
    for (const mark of frame?.marks ?? []) nodes.get(mark)?.removeAttribute('transform');
    if (!options || options.tool !== 'select') return;
    const start = points[0];
    const change = transform(display(start),display(points.at(-1)!));
    const tap = points.every(p => Math.hypot(p[0]-start[0],p[1]-start[1]) < 4*unit);
    if (frame && change) {
      if (tap) return;
      const pdf = inverse.multiply(change).multiply(view);
      const scale = Math.hypot(change.a,change.b);
      options.onTransform?.(frame.marks.map(({id,anchor}) => ({
        id, anchor: { ...anchor, size:Math.min(256,anchor.size*scale),
          points: anchor.points.map(([x,y,p,t]): InkPoint => [
            pdf.a*x+pdf.c*y+pdf.e, pdf.b*x+pdf.d*y+pdf.f, p,t,
          ]) },
      })));
      return;
    }
    const candidates = options.strokes.filter(m => nodes.has(m) && m.layerId === options.layerId);
    if (tap) {
      const mark = candidates.reverse().find(m => tapHit(m.anchor,start,start,6*unit));
      options.onSelectionChange?.(mark ? [mark.id] : []);
    } else {
      // Ignore subpixel jitter and reject points outside the lasso bounds cheaply.
      const polygon = [start];
      let left = start[0], right = left, low = start[1], high = low;
      for (const p of points) {
        const last = polygon.at(-1)!;
        if (Math.hypot(p[0]-last[0],p[1]-last[1]) < unit) continue;
        polygon.push(p);
        left = Math.min(left,p[0]); right = Math.max(right,p[0]);
        low = Math.min(low,p[1]); high = Math.max(high,p[1]);
      }
      const contains = (x: number,y: number) =>
        x >= left && x <= right && y >= low && y <= high && inside(x,y,polygon);
      options.onSelectionChange?.(candidates.filter(m => enclosed(m.anchor,contains,4*unit)).map(m => m.id));
    }
  }

  return { refresh, preview, finish, hasSelection: () => !!frame };
}
