import { useEffect, useRef, useState } from 'react';
import type { Board, DesignDiscussion, DesignPick, Rect, RunPreview, Values } from '../types.js';
import { adjust, project, zoomAt } from './geometry.js';
import type { Camera, Handle } from './geometry.js';
import { useGestures } from './gestures.js';
import { Tool } from './controls.js';
import { Preview } from './Preview.js';
import type { Definitions } from './Preview.js';

type Props = {
  threads: DesignDiscussion[]; openThread(thread: DesignDiscussion): void;
  commenting: boolean; single: boolean; boards: Board[]; selected?: Board; camera: Camera;
  blocked: boolean; phone: boolean; hand: boolean; picking: boolean; interacting: boolean; marker?: DesignPick;
  source: string; runPreview: RunPreview; shared: Values;
  setCamera(camera: Camera): void; select(board?: Board): void;
  move(board: Board, rect: Rect): void; focusBoard(board: Board): void;
  options(id: string, definitions: Definitions): void; pick(hit: DesignPick): void;
};

const corners: Handle[] = ['nw', 'ne', 'sw', 'se'];

export function Canvas(props: Props) {
  const { single, phone, boards, selected, camera, setCamera, select, interacting, picking, hand, marker } = props;
  const stage = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(false);
  const pan = hand || space;
  const editing = !single && !interacting && !props.commenting;
  const interactive = (single || interacting) && !picking && !props.commenting;
  const gestures = useGestures({ ...props, pan, enabled: !props.blocked && (editing || (single && phone && picking)) });
  const { draft, panning } = gestures;

  useEffect(() => {
    const el = stage.current!;
    if (!editing || props.blocked) return;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      if (gestures.active()) return;
      const r = el.getBoundingClientRect();
      const delta = e.deltaMode ? 16 : 1;
      if (e.ctrlKey || e.metaKey) {
        setCamera(zoomAt(camera, e.clientX - r.left, e.clientY - r.top, camera.zoom * Math.exp(-e.deltaY * delta * .01)));
      } else {
        setCamera({ ...camera, x: camera.x - e.deltaX * delta, y: camera.y - e.deltaY * delta });
      }
    }
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [camera, setCamera, editing, props.blocked]);

  return <div inert={props.blocked || props.commenting} className="sld-stage" ref={stage} tabIndex={editing ? 0 : -1} aria-label={single ? 'Preview' : 'Canvas'}
    data-mode={interactive ? 'interact' : panning ? 'panning' : pan ? 'hand' : picking ? 'pick' : 'edit'}
    {...gestures.events} onContextMenu={e => { if (!interactive && phone) e.preventDefault(); }}
    onKeyDown={e => {
      if (e.target !== e.currentTarget || !editing) return;
      if (e.key === 'Escape' && gestures.active()) { e.stopPropagation(); gestures.cancel(); }
      if (e.key === ' ') { e.preventDefault(); setSpace(true); }
      if (!picking && selected && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        props.move(selected, adjust(selected, e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0,
          e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0));
      }
    }} onKeyUp={e => { if (e.key === ' ') setSpace(false); }} onBlur={() => setSpace(false)}>
    {boards.map(original => {
      const board = draft?.id === original.id ? draft : original;
      const chosen = original === selected;
      const r = project(board, camera);
      const marked = marker?.boardId === board.id ? marker : null;
      return <div key={board.id} data-board={board.id} data-selected={chosen && editing} className="sld-board"
        style={single ? { left: camera.x, top: camera.y, width: `${100 * camera.zoom}%`, height: `${100 * camera.zoom}%` }
          : { left: r.x, top: r.y, width: r.width, height: r.height }}>
        {!single && <div className="sld-caption" data-compact={camera.zoom < .28}>
          <button type="button" title={board.title} onClick={() => select(board)} onDoubleClick={() => props.focusBoard(board)}>{board.title}</button>
          {!phone && r.width > 184 && camera.zoom >= .28 && <div onPointerDown={e => e.stopPropagation()}>
            <Tool title={`Fit ${board.title}`} icon="fit" onClick={() => props.focusBoard(board)} />
          </div>}
        </div>}
        <div className="sld-paper" style={{ width: single ? `${100 / camera.zoom}%` : board.width,
          height: single ? `${100 / camera.zoom}%` : board.height, transform: `scale(${camera.zoom})` }}>
          <Preview board={board} source={props.source} runPreview={props.runPreview} shared={props.shared} interactive={interactive}
            picking={picking && !pan} onOptions={defs => props.options(board.id, defs)} onPick={hit => props.pick({
              boardId: board.id, boardTitle: board.title, component: board.component, tag: hit.tag, text: hit.text, comment: '',
              x: hit.x, y: hit.y, width: hit.width, height: hit.height,
              ...(hit.designTitle && { designTitle: hit.designTitle.slice(0, 200) }),
              ...(hit.designId && { designId: hit.designId.slice(0, 128) }),
              ...(hit.elementId && { elementId: hit.elementId.slice(0, 128) }),
            })} />
        </div>
        {chosen && editing && !pan && !picking && corners.map(c => <span key={c} className={`sld-handle sld-${c}`}
          data-handle={c} />)}
        {marked && <div className="sld-hit" style={{ left: marked.x * camera.zoom, top: marked.y * camera.zoom,
          width: marked.width * camera.zoom, height: marked.height * camera.zoom }} />}
        {!interacting && !props.commenting && props.threads.map((t, i) => {
          const a = t.anchor;
          if (t.resolved || t.outdated || a.boardId !== board.id || a.component !== board.component) return null;
          return <button type="button" className="sld-pin" key={t.id} title={a.comment} aria-label={`Open comment ${i + 1}`}
            style={{ left: `clamp(0px, ${(a.x + a.width) * camera.zoom - 11}px, 100% - 22px)`,
              top: `clamp(0px, ${a.y * camera.zoom - 11}px, 100% - 22px)` }}
            onPointerDown={e => e.stopPropagation()} onClick={() => props.openThread(t)}>{i + 1}</button>;
        })}
      </div>;
    })}
  </div>;
}
