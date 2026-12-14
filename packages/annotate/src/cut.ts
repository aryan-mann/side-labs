import type { InkPoint, InkStroke } from './ink.js';

function interpolate(c: InkPoint, d: InkPoint, t: number): InkPoint {
  return [c[0]+(d[0]-c[0])*t, c[1]+(d[1]-c[1])*t, c[2]+(d[2]-c[2])*t, c[3]+(d[3]-c[3])*t];
}

/** Cut the sampled line against a round eraser swept from a to b. All units
 * are page units. A miss retains the original object, a complete hit returns []. */
export function splitInk<T extends InkStroke>(stroke: T, a: InkPoint, b: InkPoint, radius: number): T[] {
  const { points } = stroke;
  // Leave space for the rounded caps that freehand will add at the cut.
  const r = radius + stroke.size / 2;
  const minX = Math.min(a[0],b[0])-r, maxX = Math.max(a[0],b[0])+r;
  const minY = Math.min(a[1],b[1])-r, maxY = Math.max(a[1],b[1])+r;
  const length = Math.hypot(b[0]-a[0], b[1]-a[1]);
  const ux = (b[0]-a[0])/(length || 1), uy = (b[1]-a[1])/(length || 1);

  // The swept disk is a rectangle and two end disks. Its intersection with
  // each segment is one interval, even when neither endpoint is inside.
  function interval(c: InkPoint, d: InkPoint) {
    if (Math.max(c[0],d[0]) < minX || Math.min(c[0],d[0]) > maxX ||
        Math.max(c[1],d[1]) < minY || Math.min(c[1],d[1]) > maxY) return;
    const dx = d[0]-c[0], dy = d[1]-c[1], squared = dx*dx+dy*dy;
    let enter = Infinity, exit = -Infinity;
    function disk(center: InkPoint) {
      const x = center[0]-c[0], y = center[1]-c[1];
      const t = (x*dx+y*dy)/(squared || 1);
      const gap = r*r - (x-t*dx)**2 - (y-t*dy)**2;
      if (gap <= 0) return;
      const half = squared ? Math.sqrt(gap/squared) : Infinity;
      enter = Math.min(enter, t-half);
      exit = Math.max(exit, t+half);
    }
    disk(a);
    if (length) {
      disk(b);
      const x = c[0]-a[0], y = c[1]-a[1];
      let low = 0, high = 1;
      function clip(start: number, delta: number, min: number, max: number) {
        if (!delta) return start > min && start < max;
        const t1 = (min-start)/delta, t2 = (max-start)/delta;
        low = Math.max(low, Math.min(t1,t2));
        high = Math.min(high, Math.max(t1,t2));
        return low < high;
      }
      if (clip(x*ux+y*uy, dx*ux+dy*uy, 0,length) && clip(y*ux-x*uy, dy*ux-dx*uy, -r,r)) {
        enter = Math.min(enter,low);
        exit = Math.max(exit,high);
      }
    }
    enter = Math.max(0,enter);
    exit = Math.min(1,exit);
    if (exit-enter > 1e-9) return [enter,exit];
  }

  if (points.length === 1) return interval(points[0],points[0]) ? [] : [stroke];
  const fragments: T[] = [];
  let start = 0;
  let cap: InkPoint | undefined;
  function flush(end: number, tip?: InkPoint) {
    const run = points.slice(start,end);
    if (cap) run.unshift(cap);
    if (tip) run.push(tip);
    if (run.length > 1) fragments.push({ ...stroke, points: run });
  }
  for (let i = 1; i < points.length; i++) {
    const c = points[i-1], d = points[i];
    const cut = interval(c,d);
    if (!cut) continue;
    const [enter,exit] = cut;
    flush(i, enter > 0 ? interpolate(c,d,enter) : undefined);
    cap = exit < 1 ? interpolate(c,d,exit) : undefined;
    start = i;
  }
  if (!start) return [stroke];
  flush(points.length);
  return fragments;
}
