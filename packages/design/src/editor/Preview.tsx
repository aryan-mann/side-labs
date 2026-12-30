import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Board, Definition, Hit, Preview as Session, RunPreview, Values } from '../types.js';

export type Definitions = Record<string, Definition>;
type Props = {
  runPreview: RunPreview; source: string; board: Board; shared: Values;
  picking: boolean; interactive: boolean;
  onOptions(definitions: Definitions): void;
  onPick(hit: Hit): void;
};
type Probe = { x: number; y: number; click: boolean };

// Each artboard owns one session. Camera changes, selection, and option edits
// must not replace it (or reset state inside the running component).
export function Preview(props: Props) {
  const { runPreview, source, board, shared, picking, interactive } = props;
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const session = useRef<Session | null>(null);
  const pending = useRef<Probe | null>(null);
  const queued = useRef<Probe | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  // inspectAt has an asynchronous reply and no request ID. Serialize hover
  // requests, coalesce movement, and never mistake a hover reply for a click.
  function inspect(probe: Probe) {
    if (!session.current || pending.current?.click || queued.current?.click) return;
    if (pending.current) queued.current = probe;
    else {
      pending.current = probe;
      session.current.inspectAt(probe.x, probe.y);
    }
  }
  function clearHover() {
    if (pending.current && !pending.current.click) pending.current.x = -1;
    if (!queued.current?.click) queued.current = null;
    session.current?.highlight(null);
  }
  useLayoutEffect(() => { latest.current = props; });
  useEffect(() => {
    let active = true;
    function start() {
      if (document.hidden || session.current) return;
      setError('');
      try {
        session.current = runPreview(container.current!, {
          source, component: board.component, props: latest.current.shared, values: latest.current.board.options,
          onOptions: defs => { if (active) latest.current.onOptions(defs); },
          onStop: () => { session.current = null; pending.current = queued.current = null; },
          onError: message => { if (active) setError(message); },
          onInspect(hit) {
            if (!active) return;
            const job = pending.current, next = queued.current;
            pending.current = queued.current = null;
            if (!latest.current.picking) return;
            if (next) inspect(next);
            else if (job?.click && hit) {
              session.current?.highlight(null);
              latest.current.onPick(hit);
            } else if (job && job.x >= 0) session.current?.highlight(hit?.id ?? null);
          },
        });
      } catch (err) { setError(String(err)); }
    }
    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', start);
      session.current?.dispose();
      session.current = null;
      pending.current = queued.current = null;
    };
  }, [runPreview, source, board.component, retry]);

  useEffect(() => { session.current?.setProps(shared); }, [shared]);
  useEffect(() => { session.current?.setValues(board.options); }, [board.options]);
  useEffect(() => {
    if (!picking) {
      queued.current = null;
      if (pending.current) { pending.current.click = false; pending.current.x = -1; }
      session.current?.highlight(null);
    }
  }, [picking]);

  function probe(el: HTMLElement, clientX: number, clientY: number, click: boolean) {
    const r = el.getBoundingClientRect();
    inspect({ x: (clientX - r.left) * el.offsetWidth / r.width, y: (clientY - r.top) * el.offsetHeight / r.height, click });
  }
  return <>
    <div className="sld-frame" ref={container} inert={!interactive} />
    {!error && !interactive && !picking && <div className="sld-shield" aria-hidden="true" />}
    {error ? <div className="sld-error" role="alert" onPointerDown={e => e.stopPropagation()}>
      <strong>Preview unavailable</strong>{error}
      <button type="button" onClick={() => setRetry(n => n + 1)}>Retry</button>
    </div> : picking && <button type="button" className="sld-probe" aria-label={`Pick element in ${board.title}`}
      onPointerDown={e => e.stopPropagation()} onPointerLeave={clearHover}
      onPointerMove={e => probe(e.currentTarget, e.clientX, e.clientY, false)}
      onClick={e => {
        const r = e.currentTarget.getBoundingClientRect();
        probe(e.currentTarget, e.detail ? e.clientX : r.left + r.width / 2, e.detail ? e.clientY : r.top + r.height / 2, true);
      }} />}
  </>;
}
