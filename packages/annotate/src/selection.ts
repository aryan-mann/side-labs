// PDF text runs are absolutely positioned. Native hit testing in their gaps can
// land at the end of the *entire* layer, even for a one-pixel drag.
type Run = {
  span: HTMLElement;
  nodes: HTMLElement[];
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
};

function runsInLayer(layer: HTMLElement) {
  const origin = layer.getBoundingClientRect();
  const runs: Run[] = [];
  for (const child of Array.from(layer.children)) {
    if (!(child instanceof HTMLElement)) return [];
    if (child.tagName === 'BR') {
      runs.at(-1)?.nodes.push(child);
      continue;
    }
    if (child.tagName !== 'SPAN' || child.firstChild?.nodeType !== Node.TEXT_NODE) return [];
    const r = child.getBoundingClientRect();
    runs.push({ span: child, nodes: [child], left: r.left - origin.left, right: r.right - origin.left,
      top: r.top - origin.top, bottom: r.bottom - origin.top, height: r.height });
  }
  return runs;
}

// Keep inline styles, superscripts and line breaks together. Only repair order
// when the page looks like a single column. Never interleave parallel columns.
function orderLines(layer: HTMLElement, body: Run[], side: Run[]) {
  if (!body.length || body.some(run => run.span.dir === 'rtl')) return;
  const lines: Run[][] = [];
  for (const run of [...body].sort((a, b) => a.top - b.top)) {
    const line = lines.at(-1);
    const first = line?.[0];
    if (line && first && Math.min(first.bottom, run.bottom) - run.top > .5 * Math.min(first.height, run.height)) {
      line.push(run);
    } else lines.push([run]);
  }
  const index = new Map(body.map((run, i) => [run, i]));
  for (const line of lines) {
    line.sort((a, b) => index.get(a)! - index.get(b)!);
    for (let i = 1; i < line.length; i++) {
      const prev = line[i - 1], next = line[i];
      if (next.left - prev.right > 1.5 * Math.max(prev.height, next.height) || next.left < prev.left - 1) return;
    }
  }
  // A rotated label inside a figure isn't necessarily a separate margin note.
  const minX = body.reduce((x, run) => Math.min(x, run.left), Infinity);
  const maxX = body.reduce((x, run) => Math.max(x, run.right), -Infinity);
  if (side.some(run => (run.left + run.right) / 2 > minX && (run.left + run.right) / 2 < maxX)) return;
  const ordered = [...lines.flat(), ...side].flatMap(run => run.nodes);
  if (ordered.length !== layer.childElementCount || ordered.every((node, i) => node === layer.children[i])) return;
  const fragment = layer.ownerDocument.createDocumentFragment();
  for (const node of ordered) fragment.append(node);
  layer.replaceChildren(fragment);
}

function nearestRun(runs: Run[], x: number, y: number) {
  let best: Run | undefined;
  let distance = Infinity;
  for (const run of runs) {
    const dx = Math.max(0, run.left - x, x - run.right);
    const dy = Math.max(0, run.top - y, y - run.bottom);
    // Prefer the current line when dragging into the margin.
    const score = dy * dy + Math.min(dx, run.height * 2) ** 2 * .04;
    if (score < distance || (score === distance && best && dx < Math.max(best.left - x, x - best.right))) {
      best = run;
      distance = score;
    }
  }
  return best;
}

export function guideSelection(layer: HTMLElement, signal: AbortSignal) {
  if (layer.dataset.mainRotation !== '0') return;
  const runs = runsInLayer(layer);
  const horizontal = runs.filter(r => !r.span.style.getPropertyValue('--rotate'));
  if (!horizontal.length) return;
  const side = runs.filter(r => r.span.style.getPropertyValue('--rotate'));
  orderLines(layer, horizontal, side);
  const doc = layer.ownerDocument;
  const spans = new Set(horizontal.map(r => r.span));
  type Point = { node: Node; offset: number };
  let anchor: Point | null = null;
  let snap: Point | null = null;
  function caretAt(x: number, y: number): Point | null {
    const position = doc.caretPositionFromPoint?.(x, y);
    if (position) return { node: position.offsetNode, offset: position.offset };
    const range = doc.caretRangeFromPoint?.(x, y);
    return range ? { node: range.startContainer, offset: range.startOffset } : null;
  }
  function reset() { anchor = snap = null; }
  // Blink applies its native drag selection after mousemove, even if canceled.
  // Fix the focus before the host reads the quote and its rectangles.
  function applySnap() {
    const selection = doc.getSelection();
    if (!anchor || !snap || !selection) return;
    if (selection.focusNode === snap.node && selection.focusOffset === snap.offset &&
        selection.anchorNode === anchor.node && selection.anchorOffset === anchor.offset) return;
    selection.setBaseAndExtent(anchor.node, anchor.offset, snap.node, snap.offset);
  }
  doc.addEventListener('selectionchange', applySnap, { signal });
  layer.addEventListener('mousedown', e => {
    reset();
    if (e.button !== 0 || e.detail !== 1 || e.shiftKey || !spans.has(e.target as HTMLElement)) return;
    const start = caretAt(e.clientX, e.clientY);
    if (start && start.node.parentElement === e.target) anchor = start;
  }, { signal });

  function adjust(e: MouseEvent) {
    snap = null;
    if (!anchor) return;
    if (spans.has(e.target as HTMLElement)) {
      const point = caretAt(e.clientX, e.clientY);
      if (point?.node.parentElement === e.target) {
        snap = point;
        applySnap();
        return;
      }
    }
    const bounds = layer.getBoundingClientRect();
    const x = e.clientX - bounds.left, y = e.clientY - bounds.top;
    if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) return;
    const run = nearestRun(horizontal, x, y);
    if (!run || run.span.dir === 'rtl') return;
    const node = run.span.firstChild!;
    let offset = x <= run.left ? 0 : node.textContent!.length;
    if (x > run.left && x < run.right) {
      // Resolve character widths using the browser's shaped and scaled glyphs.
      const cy = bounds.top + (run.top + run.bottom) / 2;
      const caret = caretAt(e.clientX, cy);
      if (caret?.node !== node) return;
      offset = caret.offset;
    }
    snap = { node, offset };
    applySnap();
  }
  doc.addEventListener('mousemove', e => {
    if (!(e.buttons & 1)) reset();
    if (anchor) adjust(e);
  }, { signal });
  doc.addEventListener('mouseup', e => {
    adjust(e);
    reset();
  }, { signal });
  doc.defaultView?.addEventListener('blur', reset, { signal });
}
