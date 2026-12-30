import { useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import type { Board, Rect } from '../types.js';
import { adjust, zoomAt } from './geometry.js';
import type { Camera, Handle } from './geometry.js';

type Point = { x: number; y: number };
function measure(points: Map<number, Point>) {
  const [a, b = a] = points.values();
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
}
type Gesture = {
  touch: boolean; points: Map<number, Point>; origin: ReturnType<typeof measure>;
  camera: Camera; latest: Camera; moved: boolean; tap?: Board; button: boolean;
  board?: Board; handle?: Handle; rect?: Rect;
};
type Props = {
  enabled: boolean; pan: boolean; picking: boolean; phone: boolean; single: boolean;
  boards: Board[]; camera: Camera; setCamera(camera: Camera): void;
  select(board?: Board): void; move(board: Board, rect: Rect): void;
};

// Capture above preview overlays, including buttons. Leave taps to the actual
// button so a pick uses its local CSS coordinates and keyboard clicks still work.
export function useGestures({ enabled, pan, picking, phone, single, boards, camera, setCamera, select, move }: Props) {
  const session = useRef<Gesture | null>(null);
  const suppress = useRef(false);
  const [draft, setDraft] = useState<Board>();
  const [panning, setPanning] = useState(false);
  function cancel() {
    if (!session.current) return;
    session.current = null;
    suppress.current = true;
    setDraft(undefined);
    setPanning(false);
  }
  useLayoutEffect(() => {
    window.addEventListener('blur', cancel);
    return () => { window.removeEventListener('blur', cancel); cancel(); };
  }, [enabled, pan, picking, phone, boards]);

  function point(e: PointerEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!session.current) suppress.current = false;
    if (!enabled || (e.button !== 0 && e.button !== 1)) return;
    const touch = e.pointerType === 'touch';
    const target = e.target as Element;
    const button = target.closest('button');
    const caption = button?.parentElement?.classList.contains('sld-caption');
    if (!touch && (button && !caption || single || session.current)) return;
    const p = point(e);
    if (touch) {
      // Keep the original target captured for a native click on a stationary tap.
      (button ?? target).setPointerCapture(e.pointerId);
    } else {
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const current = session.current;
    if (current) {
      if (!current.touch) return;
      // A second contact irrevocably cancels any proposed edit or tap.
      current.points.set(e.pointerId, p);
      current.camera = current.latest;
      current.origin = measure(current.points);
      current.board = undefined;
      current.moved = suppress.current = true;
      setDraft(undefined);
      setPanning(true);
      return;
    }
    const id = target.closest<HTMLElement>('[data-board]')?.dataset.board;
    const board = boards.find(b => b.id === id);
    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined;
    const points = new Map([[e.pointerId, p]]);
    const edit = !single && !picking && !pan && e.button === 0 && (!touch || phone || handle || caption);
    session.current = {
      touch, points, camera, latest: camera, origin: measure(points), moved: false, tap: board,
      board: edit && (!button || caption) ? board : undefined, button: !!button, handle,
    };
    if (!touch && !pan && board && !picking) select(board);
  }
  function update(e: PointerEvent<HTMLDivElement>) {
    const s = session.current;
    if (!s?.points.has(e.pointerId)) return;
    if (s.touch) e.stopPropagation(); // no hover probes during a gesture
    s.points.set(e.pointerId, point(e));
    const now = measure(s.points);
    const dx = now.x - s.origin.x, dy = now.y - s.origin.y;
    if (!s.moved && Math.hypot(dx, dy) < (s.touch ? 7 : 2)) return;
    s.moved = suppress.current = true;
    if (s.board) {
      const z = s.camera.zoom;
      s.rect = adjust(s.board, Math.round(dx / z), Math.round(dy / z), s.handle);
      setDraft({ ...s.board, ...s.rect });
    } else {
      const ratio = s.origin.distance ? now.distance / s.origin.distance : 1;
      const zoomed = zoomAt(s.camera, s.origin.x, s.origin.y, s.camera.zoom * ratio);
      s.latest = { ...zoomed, x: zoomed.x + dx, y: zoomed.y + dy };
      setCamera(s.latest);
      setPanning(true);
    }
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    const s = session.current;
    if (!s?.points.has(e.pointerId)) return;
    if (e.type !== 'pointerup') { cancel(); return; }
    s.points.delete(e.pointerId);
    if (s.points.size) {
      // Continue panning smoothly from the last pinch, never resume an edit.
      s.camera = s.latest;
      s.origin = measure(s.points);
      return;
    }
    session.current = null;
    setDraft(undefined);
    setPanning(false);
    if (s.board && s.rect) { select(s.board); move(s.board, s.rect); }
    else if (!s.moved && !s.button && !picking && (!pan || phone)) select(s.tap);
  }
  function click(e: MouseEvent) {
    if (suppress.current && e.detail) { e.preventDefault(); e.stopPropagation(); }
  }
  return { draft, panning, cancel, active: () => !!session.current, events: {
    onPointerDownCapture: start, onPointerMoveCapture: update, onPointerUpCapture: finish,
    onLostPointerCaptureCapture: finish, onPointerCancelCapture: finish, onClickCapture: click,
  } };
}
