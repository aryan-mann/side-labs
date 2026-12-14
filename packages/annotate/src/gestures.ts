import type { InkOptions } from './ink.js';

// One gesture owner for the entire viewport, including the gaps between pages.
export function navigation(root: HTMLElement, get: () => InkOptions | undefined) {
  const events = new AbortController();
  const listener = { signal: events.signal, capture: true };
  const fingers = new Map<number, PointerEvent>();
  const original = root.style.touchAction;
  let writing = false, quietUntil = 0, enabled = false;
  let pinch: { distance: number; zoom: number; ratio: number; x: number; y: number;
    page: number; top: number; slots: HTMLElement[] } | undefined;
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
    for (const slot of gesture.slots) {
      slot.style.transform = slot.style.transformOrigin = '';
    }
    const zoom = Math.round(gesture.zoom * gesture.ratio * 100) / 100;
    if (!commit || zoom === gesture.zoom) return;
    const newX = (root.scrollLeft + gesture.x) * zoom / gesture.zoom - gesture.x;
    get()?.onZoom?.(zoom);
    requestAnimationFrame(() => {
      const slot = root.children[gesture.page] as HTMLElement | undefined;
      if (slot) root.scrollTo(newX, slot.offsetTop + gesture.top * slot.offsetHeight - gesture.y);
    });
  }
  function cancel() {
    stop();
    endPinch(false);
    fingers.clear();
  }
  root.addEventListener('pointerdown', e => {
    if (!enabled || e.pointerType !== 'touch') return;
    e.preventDefault();
    if (writing || performance.now() < quietUntil || Math.max(e.width, e.height) > 48 || fingers.size >= 2) return;
    stop();
    fingers.set(e.pointerId, e);
    root.setPointerCapture(e.pointerId);
    if (fingers.size !== 2 || !get()?.onZoom) return;
    const [a,b] = [...fingers.values()];
    const bounds = root.getBoundingClientRect();
    const x = (a.clientX+b.clientX)/2 - bounds.left, y = (a.clientY+b.clientY)/2 - bounds.top;
    const slots = Array.from(root.children) as HTMLElement[];
    const page = slots.findIndex(s => s.offsetTop+s.offsetHeight >= root.scrollTop+y);
    if (page < 0) return;
    pinch = { x, y, page, zoom: get()?.zoom ?? 1, ratio: 1, slots,
      top: (root.scrollTop+y-slots[page].offsetTop)/slots[page].offsetHeight,
      distance: Math.max(1, Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)) };
    for (const slot of slots) {
      slot.style.transformOrigin = (root.scrollLeft+x-slot.offsetLeft)+'px '+(root.scrollTop+y-slot.offsetTop)+'px';
    }
  }, listener);
  root.addEventListener('pointermove', e => {
    const previous = fingers.get(e.pointerId);
    if (!previous) return;
    fingers.set(e.pointerId, e);
    if (pinch) {
      const [a,b] = [...fingers.values()];
      const scale = Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY) / pinch.distance;
      pinch.ratio = Math.max(1, Math.min(3, scale * pinch.zoom)) / pinch.zoom;
      for (const slot of pinch.slots) slot.style.transform = 'scale(' + pinch.ratio + ')';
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
