import { useEffect, useRef } from 'react';
import type { PdfHighlight } from '@side-labs/annotate';

// PDF selection changes on every drag movement. Wait for release before
// presenting a composer so it never intercepts the rest of the gesture.
export function useSelection(open: (anchor: PdfHighlight) => void) {
  const pending = useRef<PdfHighlight | null>(null);
  const dragging = useRef(false);
  const frame = useRef(0);
  const latest = useRef(open);
  latest.current = open;

  function schedule() {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (!dragging.current && pending.current) {
        const anchor = pending.current;
        pending.current = null;
        latest.current(anchor);
      }
    });
  }
  function clear() {
    pending.current = null;
    window.getSelection()?.removeAllRanges();
  }
  useEffect(() => {
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    document.addEventListener('pointerdown', e => {
      if (e.isPrimary && e.button === 0) dragging.current = true;
    }, options);
    function finish() {
      dragging.current = false;
      if (pending.current) schedule();
    }
    document.addEventListener('pointerup', finish, options);
    document.addEventListener('pointercancel', finish, options);
    window.addEventListener('blur', finish, options);
    return () => { events.abort(); cancelAnimationFrame(frame.current); };
  }, []);

  return {
    clear,
    change(anchor: PdfHighlight | null) {
      pending.current = anchor;
      if (anchor && !dragging.current) schedule();
    },
  };
}
