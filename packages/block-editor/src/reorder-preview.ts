type Slot = { index: number; y: number };
type Motion = { animation: Animation; delta: number; lifted: boolean };

/** A visual-only reorder. Original layout stays available for hit testing while blocks move. */
export function createReorderPreview(shell: HTMLElement, blocks: HTMLElement[], grip: HTMLElement, from: number, downY: number) {
  const start = shell.getBoundingClientRect().top;
  const slots = blocks.map(element => {
    const { top, bottom } = element.getBoundingClientRect();
    return { top: top - start, bottom: bottom - start };
  });
  const gripTop = grip.getBoundingClientRect().top - start;
  const source = slots[from];
  const span = Math.max(1, slots[from + 1] ? slots[from + 1].top - source.top
    : source.bottom - source.top + (from > 0 ? Math.max(0, source.top - slots[from - 1].bottom) : 0));
  const motion = new Map<number, Motion>();
  const reduced = shell.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)');
  let displacedFrom = from, displacedTo = from;

  function translate(index: number, delta: number, lifted = false) {
    const previous = motion.get(index);
    if (previous?.delta === delta && previous.lifted === lifted) return;
    const isGrip = index === -1;
    const element = isGrip ? grip : blocks[index];
    const baseTop = isGrip ? gripTop : slots[index].top;
    if (!element.animate || (!previous && !delta && !lifted)) return;
    const duration = lifted || reduced?.matches ? 0 : 140;
    const current = duration ? element.getBoundingClientRect().top - shell.getBoundingClientRect().top - baseTop : delta;
    previous?.animation.cancel();
    if (!lifted && delta === 0 && (!duration || Math.abs(current) < 0.5)) { motion.delete(index); return; }
    const frame = (dy: number) => ({ translate: `0px ${dy}px`, ...(lifted && { opacity: isGrip ? 1 : 0.88, zIndex: isGrip ? '6' : '5' }) });
    const animation = element.animate([frame(current), frame(delta)], { duration, easing: 'cubic-bezier(.2,.75,.35,1)', fill: 'both' });
    const record = { animation, delta, lifted };
    motion.set(index, record);
    if (!lifted && delta === 0) animation.onfinish = () => {
      if (motion.get(index) !== record) return;
      motion.delete(index);
      animation.cancel();
    };
  }
  function slotAt(clientY: number): Slot {
    const y = clientY - shell.getBoundingClientRect().top;
    let low = 0, high = slots.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const rect = slots[mid];
      if (y < (rect.top + rect.bottom) / 2) high = mid;
      else low = mid + 1;
    }
    const index = low;
    const marker = index <= from ? slots[index].top - 3 : slots[index - 1].bottom - span + 3;
    return { index, y: marker };
  }
  function update(clientY: number, slot: Slot | undefined) {
    const index = slot?.index ?? from;
    const first = Math.min(from, index), last = Math.max(from, index - 1);
    if (first !== displacedFrom || last !== displacedTo) {
      // Revisit only the range that changed from the prior slot, not the whole post.
      for (let i = Math.min(first, displacedFrom); i <= Math.max(last, displacedTo); i++) {
        if (i === from) continue;
        translate(i, i < first || i > last ? 0 : i < from ? span : -span);
      }
      displacedFrom = first; displacedTo = last;
    }
    const delta = clientY - downY + start - shell.getBoundingClientRect().top;
    translate(from, delta, true);
    translate(-1, delta, true);
  }
  function clear() {
    for (const { animation } of motion.values()) animation.cancel();
    motion.clear();
  }
  function settle() {
    for (const index of motion.keys()) translate(index, 0);
  }
  return { slotAt, update, clear, settle };
}
