import type { InkOptions } from './ink.js';

// One gesture owner for the entire viewport, including the gaps between pages.
export function navigation(root: HTMLElement, get: () => InkOptions | undefined) {
  const events = new AbortController();
  const listener = { signal: events.signal, capture: true };
  const fingers = new Map<number, PointerEvent>();
  const original = root.style.touchAction;
  let writing = false, quietUntil = 0, enabled = false;
  let pinch: { distance: number; zoom: number; ratio: number; x: number; y: number;
    left: number; top: number; dx: number; dy: number; page: number; slots: HTMLElement[];
    bounds: DOMRect; width: number; height: number; contentY: number; viewportWidth: number; viewportHeight: number } | undefined;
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
    if (!commit) return;
    const position = () => {
      const slot = root.children[gesture.page] as HTMLElement | undefined;
      if (slot) root.scrollTo(slot.offsetLeft + gesture.left * slot.offsetWidth - gesture.x - gesture.dx,
        slot.offsetTop + gesture.top * slot.offsetHeight - gesture.y - gesture.dy);
    };
    if (zoom === gesture.zoom) return position();
    // The host commits controlled zoom on its own schedule. Anchor the same
    // page point under the final midpoint as soon as layout changes, before paint.
    const resize = new ResizeObserver(() => { resize.disconnect(); position(); });
    resize.observe(gesture.slots[gesture.page]);
    get()?.onZoom?.(zoom);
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
    if (fingers.size !== 2) return;
    const [a,b] = [...fingers.values()];
    const bounds = root.getBoundingClientRect();
    const x = (a.clientX+b.clientX)/2 - bounds.left, y = (a.clientY+b.clientY)/2 - bounds.top;
    const slots = Array.from(root.children) as HTMLElement[];
    const page = slots.findIndex(s => s.offsetTop+s.offsetHeight >= root.scrollTop+y);
    if (page < 0) return;
    const contentX = root.scrollLeft + x, contentY = root.scrollTop + y;
    const last = slots.at(-1)!;
    pinch = { x, y, page, zoom: get()?.zoom ?? 1, ratio: 1, slots, dx: 0, dy: 0, bounds, contentY,
      width: slots[page].offsetWidth, height: last.offsetTop + last.offsetHeight,
      viewportWidth: root.clientWidth, viewportHeight: root.clientHeight,
      left: (contentX-slots[page].offsetLeft)/slots[page].offsetWidth,
      top: (contentY-slots[page].offsetTop)/slots[page].offsetHeight,
      distance: Math.max(1, Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)) };
    const origins = slots.map(slot => (contentX-slot.offsetLeft)+'px '+(contentY-slot.offsetTop)+'px');
    slots.forEach((slot,i) => { slot.style.transformOrigin = origins[i]; });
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
      pinch.ratio = get()?.onZoom ? Math.max(1, Math.min(3, scale * pinch.zoom)) / pinch.zoom : 1;
      const { bounds, ratio } = pinch;
      const dx = (a.clientX+b.clientX)/2 - bounds.left - pinch.x;
      const dy = (a.clientY+b.clientY)/2 - bounds.top - pinch.y;
      // Clamp to the scaled document so a pan at fit width cannot pull it sideways.
      const left = pinch.left * pinch.width * ratio - pinch.x;
      const top = pinch.contentY * ratio - pinch.y;
      pinch.dx = left - Math.max(0, Math.min(pinch.width * ratio - pinch.viewportWidth, left - dx));
      pinch.dy = top - Math.max(0, Math.min(pinch.height * ratio - pinch.viewportHeight, top - dy));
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
