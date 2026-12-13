import { Icon } from './icons';
import { useEffect, useId, useRef, useState } from 'react';
import type { PdfSection } from '@side-labs/annotate';

interface Props {
  page: number;
  count: number;
  sections: PdfSection[] | null;
  readingLine: number;
  navigate: (page: number, top?: number) => void;
}

export function Navigation({ page, count, sections, readingLine, navigate }: Props) {
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  function go(n: number, top?: number) {
    close();
    navigate(n, top);
  }
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') close(); }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const showPages = pages || !sections?.length;
  useEffect(() => {
    if (!open) return;
    const list = root.current?.querySelector<HTMLElement>('.destinations');
    const current = list?.querySelector<HTMLElement>('[aria-current=page]');
    if (list) list.scrollTop = current ? current.offsetTop - list.clientHeight / 3 : 0;
  }, [open, showPages]);

  const sectionIndex = sections?.reduce((last, s, i) =>
    s.page < page || (s.page === page && s.top <= readingLine) ? i : last, -1);
  return <div ref={root} className="navigation">
    <button ref={trigger} type="button" className="jump" aria-label={'Jump to page or section, page ' + page + ' of ' + count}
      aria-expanded={open} aria-controls={id} disabled={!count} onClick={() => setOpen(!open)}>
      <span>{page} <span className="total">/ {count || '…'}</span></span><Icon name="down" />
    </button>
    {open && <div className="navigation-panel" id={id} role="dialog" aria-label="Jump to page or section">
      <form onSubmit={e => {
        e.preventDefault();
        const value = Number(new FormData(e.currentTarget).get('page'));
        if (Number.isInteger(value) && value >= 1 && value <= count) go(value);
      }}>
        <label>Go to page <input name="page" type="number" min={1} max={count} required
          inputMode="numeric" defaultValue={page} onFocus={e => e.target.select()} /></label>
        <button type="submit">Go</button>
      </form>
      <div className="switch" role="group" aria-label="Browse by">
        <button disabled={!sections?.length} aria-pressed={!showPages} onClick={() => setPages(false)}>Sections</button>
        <button aria-pressed={showPages} onClick={() => setPages(true)}>Pages</button>
      </div>
      {!showPages && sections?.[0]?.source === 'detected' && <small>Detected from headings</small>}
      <div className={'destinations ' + (showPages ? 'numbers' : 'sections')}>
        {showPages ? Array.from({ length: count }, (_, i) =>
          <button key={i} aria-label={'Page ' + (i + 1)} aria-current={page === i + 1 ? 'page' : undefined}
            onClick={() => go(i + 1)}>{i + 1}</button>
        ) : sections?.map((s, i) =>
          <button key={i} aria-current={i === sectionIndex ? 'page' : undefined}
            style={{ paddingLeft: 10 + Math.min(3, s.depth) * 14 }}
            onClick={() => go(s.page, s.top)}><span>{s.title}</span><span>{s.page}</span></button>
        )}
      </div>
    </div>}
  </div>;
}
