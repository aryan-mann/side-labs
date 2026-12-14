import { pendingZoom } from './zoom.js';
import type { InkOptions } from './ink.js';

// Use the same subpixel scale for the preview and committed layout.
const pinchZoom = (zoom: number) => Math.max(1, Math.min(3, Math.round(zoom * 10000) / 10000));

// One gesture owner for the entire viewport, including the gaps between pages.
export function navigation(root: HTMLElement, get: () => InkOptions | undefined) {
  const events = new AbortController();
  const listener = { signal: events.signal, capture: true };
  const fingers = new Map<number, PointerEvent>();
  const original = root.style.touchAction;
  let writing = false, quietUntil = 0, enabled = false;
  let pinch: { distance: number; zoom: number; ratio: number; x: number; y: number;
    left: number; top: number; dx: number; dy: number; page: number; slots: HTMLElement[];
    bounds: DOMRect; width: number; height: number; gap: number; contentY: number; viewportWidth: number; viewportHeight: number } | undefined;
  let vx = 0, vy = 0, momentum = 0;

  function coast() {
    if (Math.hypot(vx, vy) < .5) return;
    root.scrollBy(vx, vy);
    vx *= .91; vy *= .91;
    momentum = requestAnimationFrame(coast);
  }
  function stop() {
    cancelAnimationFrame(momentum);
    vx = vy = 0;
  }
  function endPinch(commit: boolean) {
    const gesture = pinch;
    if (!gesture) return;
    pinch = undefined;
    const zoom = gesture.ratio === 1 ? gesture.zoom : pinchZoom(gesture.zoom * gesture.ratio);
    let timeout = 0;
    const settle = (applied?: number) => {
      clearTimeout(timeout);
      pendingZoom.delete(root);
      for (const slot of gesture.slots) slot.style.transform = slot.style.transformOrigin = '';
      const anchor = gesture.slots[gesture.page];
      if (applied !== zoom || anchor.parentElement !== root) return false;
      const rect = anchor.getBoundingClientRect();
      const bounds = root.getBoundingClientRect();
      root.scrollTo(root.scrollLeft + rect.left - bounds.left + gesture.left * rect.width - gesture.x - gesture.dx,
        root.scrollTop + rect.top - bounds.top + gesture.top * rect.height - gesture.y - gesture.dy);
      return true;
    };
    if (!commit || zoom === gesture.zoom) {
      settle(commit ? zoom : undefined);
      return;
    }
    pendingZoom.set(root, settle);
    // A controlled host may decline a zoom request.
    timeout = window.setTimeout(settle, 500);
    get()?.onZoom?.(zoom);
  }
  function cancel() {
    stop();
    pendingZoom.get(root)?.();
    endPinch(false);
    fingers.clear();
  }
  root.addEventListener('pointerdown', e => {
    if (!enabled || e.pointerType !== 'touch') return;
    e.preventDefault();
    if (writing || performance.now() < quietUntil || Math.max(e.width, e.height) > 48 || fingers.size >= 2) return;
    stop();
    pendingZoom.get(root)?.();
    fingers.set(e.pointerId, e);
    root.setPointerCapture(e.pointerId);
    if (fingers.size !== 2) return;
    const [a,b] = [...fingers.values()];
    const bounds = root.getBoundingClientRect();
    const x = (a.clientX+b.clientX)/2 - bounds.left, y = (a.clientY+b.clientY)/2 - bounds.top;
    const slots = Array.from(root.children) as HTMLElement[];
    const rects = slots.map(slot => slot.getBoundingClientRect());
    const page = rects.findIndex(rect => rect.bottom >= bounds.top + y);
    if (page < 0) return;
    const anchor = rects[page];
    const gap = rects.length > 1 ? rects[1].top - rects[0].bottom : 0;
    const contentY = root.scrollTop + y;
    pinch = { x, y, page, zoom: get()?.zoom ?? 1, ratio: 1, slots, dx: 0, dy: 0, bounds, contentY, gap,
      width: anchor.width, height: rects.at(-1)!.bottom - rects[0].top,
      viewportWidth: root.clientWidth, viewportHeight: root.clientHeight,
      left: (bounds.left+x-anchor.left)/anchor.width, top: (bounds.top+y-anchor.top)/anchor.height,
      distance: Math.max(1, Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)) };
    // Page gutters stay fixed in layout. Exclude them from the preview scale too.
    slots.forEach((slot,i) => {
      const ox = bounds.left + x - rects[i].left;
      const oy = bounds.top + y - rects[i].top + (i-page)*gap;
      slot.style.transformOrigin = ox + 'px ' + oy + 'px';
    });
  }, listener);
  root.addEventListener('pointermove', e => {
    const previous = fingers.get(e.pointerId);
    if (!previous) return;
    fingers.set(e.pointerId, e);
    if (pinch) {
      const [a,b] = [...fingers.values()];
      const distance = Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
      // Allow a little finger drift during a two-finger drag.
      const scale = Math.abs(distance-pinch.distance) < 3 ? 1 : distance / pinch.distance;
      pinch.ratio = get()?.onZoom && scale !== 1 ? pinchZoom(scale * pinch.zoom) / pinch.zoom : 1;
      const { bounds, ratio } = pinch;
      const dx = (a.clientX+b.clientX)/2 - bounds.left - pinch.x;
      const dy = (a.clientY+b.clientY)/2 - bounds.top - pinch.y;
      // Clamp to the scaled document so a pan at fit width cannot pull it sideways.
      const left = pinch.left * pinch.width * ratio - pinch.x;
      const fixed = pinch.gap * (1-ratio);
      const top = pinch.contentY * ratio + fixed * pinch.page - pinch.y;
      const height = pinch.height * ratio + fixed * (pinch.slots.length-1);
      pinch.dx = left - Math.max(0, Math.min(pinch.width * ratio - pinch.viewportWidth, left - dx));
      pinch.dy = top - Math.max(0, Math.min(height - pinch.viewportHeight, top - dy));
      for (const slot of pinch.slots) {
        slot.style.transform = 'translate(' + pinch.dx + 'px,' + pinch.dy + 'px) scale(' + pinch.ratio + ')';
      }
    } else if (fingers.size === 1) {
      const dx = previous.clientX-e.clientX, dy = previous.clientY-e.clientY;
      const weight = 16 / Math.max(8, e.timeStamp-previous.timeStamp);
      vx = vx*.5 + dx*weight*.5;
      vy = vy*.5 + dy*weight*.5;
      root.scrollBy(dx,dy);
    }
  }, listener);
  for (const event of ['pointerup','pointercancel','lostpointercapture'] as const) {
    root.addEventListener(event, e => {
      const prev = fingers.get(e.pointerId);
      if (!prev) return;
      fingers.delete(e.pointerId);
      if (pinch) {
        endPinch(event === 'pointerup');
        fingers.clear();
      } else if (event === 'pointerup' && !fingers.size && e.timeStamp-prev.timeStamp < 60) coast();
    }, listener);
  }
  window.addEventListener('blur', cancel, listener);
  return {
    begin() {
      if (writing) return false;
      cancel();
      writing = true;
      return true;
    },
    end() { writing = false; quietUntil = performance.now() + 160; },
    refresh() {
      const options = get();
      enabled = !!options && options.tool !== 'off';
      if (!enabled) cancel();
      root.style.touchAction = enabled ? options?.onZoom ? 'none' : 'pinch-zoom' : original;
    },
    destroy() { cancel(); events.abort(); root.style.touchAction = original; },
  };
}
