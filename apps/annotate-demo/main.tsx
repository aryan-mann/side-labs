import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PdfViewer } from '@side-labs/annotate/react';
import { createInkLayer } from '@side-labs/annotate/ink';
import { InkTools } from './ink-tools';
import type { PdfAnchor, PdfLoadingState, PdfMode, PdfSection } from '@side-labs/annotate';
import { Icon } from './icons';
import { Navigation } from './navigation';
import { conversation, load, useNotes, type Note, type Snapshot } from './storage';
import { Composer } from './composer';
import { useSelection } from './use-selection';
import '@side-labs/annotate/style.css';
import './host.css';

const { GlobalWorkerOptions } = await import('pdfjs-dist');
GlobalWorkerOptions.workerSrc = workerUrl;

function LoadingIndicator({ state, retry }: { state: PdfLoadingState; retry: () => void }) {
  if (state.phase === 'ready') return null;
  if (state.phase === 'error') return <div className="load-overlay failed" role="alert">
    <div>
      <b>{state.page === null ? 'Could not open this PDF' : 'Could not show page ' + state.page}</b>
      <p>{state.error.message}</p>
      <button onClick={retry}>Try again</button>
    </div>
  </div>;

  const percent = state.phase === 'loading' && state.total ? Math.floor(state.loaded * 100 / state.total) : null;
  const label = state.phase === 'rendering' ? 'Rendering page ' + state.page + '…'
    : percent === null || percent === 100 ? 'Opening PDF…' : 'Loading PDF · ' + percent + '%';
  return <div className="load-overlay" role="status">
    <div className="load-badge">
      <span>{label}</span>
      <progress aria-label="PDF loading progress" max={100} value={percent ?? undefined} />
    </div>
  </div>;
}

type ReaderProps = { documentId: string } & (
  | { source: File; initial?: undefined }
  | { source: string; initial: Snapshot }
);

function Reader({ source, documentId, initial }: ReaderProps) {
  const [page, setPage] = useState(() => initial ? Number(location.hash.match(/^#page=([1-9]\d*)$/)?.[1] ?? 1) : 1);
  const [count, setCount] = useState(0);
  const practice = (initial ? initial.name : source.name) === 'pen-practice.pdf';
  const [mode, setMode] = useState<PdfMode>(initial || practice ? 'continuous' : 'single');
  const [ink] = useState(createInkLayer);
  const [input, setInput] = useState<'auto' | 'read' | 'write'>(practice ? 'write' : 'auto');
  const [sections, setSections] = useState<PdfSection[] | null>(null);
  const [readingLine, setReadingLine] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [box, setBox] = useState(false);
  const [pending, setPending] = useState<Note | null>(null);
  const { notes, setNotes, status, flush, reload } = useNotes(initial);
  const [group, setGroup] = useState('A');
  const [activeId, setActive] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState<PdfLoadingState>({
    phase: 'loading', documentId, page: null, loaded: 0, total: null,
  });
  const visible = useMemo(() => notes.filter((note): note is Note =>
    note.set === group && note.anchor.kind !== 'ink'), [notes, group]);
  const active = pending ?? visible.find(note => note.id === activeId);
  const selection = useSelection(anchor => {
    setPending({ id: crypto.randomUUID(), anchor, set: group, comment: '' });
    setActive(null);
  });
  const paper = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLElement>(null);
  const pendingJump = useRef<{ page: number; top: number; mark?: string } | null>(null);
  useEffect(() => {
    if (initial) history.replaceState(null, '', '#page=' + page);
  }, [page, initial]);

  function finishJump() {
    const target = pendingJump.current;
    if (!target || !paper.current) return;
    const surface = paper.current.querySelector<HTMLElement>('[data-page-number="' + target.page + '"]');
    if (!surface || surface.parentElement?.getAttribute('aria-busy') !== 'false') return;
    pendingJump.current = null;
    if (target.mark) {
      setActive(target.mark);
      surface.querySelector('[data-annotation-id="' + CSS.escape(target.mark) + '"]')
        ?.scrollIntoView({ block: 'center', inline: 'nearest' });
      return;
    }
    const scroller = surface.closest<HTMLElement>('.sla-viewer')!;
    const pos = surface.getBoundingClientRect();
    const offset = target.top ? Math.max(0, target.top * pos.height - 45) : 0;
    scroller.scrollTo(0, scroller.scrollTop + pos.top - scroller.getBoundingClientRect().top + offset);
    if (initial && matchMedia('(max-width: 740px)').matches) window.scrollTo(0, 0);
  }

  function navigate(page: number, top = 0, mark?: string) {
    aside.current?.hidePopover();
    clearSelection();
    pendingJump.current = { page, top, mark };
    setPage(page);
    requestAnimationFrame(finishJump);
  }
  function clearSelection() {
    setPending(null);
    setActive(null);
    selection.clear();
  }

  function save(note: Note) {
    setNotes(all => all.some(n => n.id === note.id)
      ? all.map(n => n.id === note.id ? note : n) : [...all, note]);
    setPending(null);
    setActive(note.id);
  }

  function addBox(anchor: PdfAnchor) {
    clearSelection();
    save({ id: crypto.randomUUID(), anchor, set: group, comment: '' });
    setBox(false);
  }

  return <>
    <header>
      <div className="identity">
        {initial ? <><Icon name="file" /><span className="filename">{initial.name}</span></> :
          <button title="Open another PDF" onClick={() => document.getElementById('open-file')?.click()}>
            <Icon name="file" /><span className="filename">{source.name}</span>
          </button>}
        {initial && <span className="save" role="status" title={status}>
          {status === 'Saved' ? <><Icon name="saved" /><span className="sr-only">Saved</span></> : status}
        </span>}
        {status === 'Not saved' && <button onClick={flush}>Retry</button>}
      </div>
      <nav aria-label="Page controls">
        <button className="step" title="Previous page" aria-label="Previous" disabled={page <= 1}
          onClick={() => navigate(page - 1)}><Icon name="prev" /></button>
        <Navigation page={page} count={count} sections={sections} readingLine={readingLine} navigate={navigate} />
        <button className="step" title="Next page" aria-label="Next" disabled={page >= count}
          onClick={() => navigate(page + 1)}><Icon name="next" /></button>
        <span className="divider" />
        <label className="picker" title="Zoom">
          {zoom === 1 ? 'Fit' : Math.round(zoom * 100) + '%'}<Icon name="down" />
          <select aria-label="Zoom" value={zoom} onChange={e => setZoom(Number(e.target.value))}>
            {[...new Set([1,1.25,1.5,2,3,zoom])].sort((a,b) => a-b).map(z =>
              <option key={z} value={z}>{z === 1 ? 'Fit width' : Math.round(z*100) + '%'}</option>)}
          </select>
        </label>
        <label className="picker" title={mode === 'continuous' ? 'Continuous scrolling' : 'Single page'}>
          <Icon name={mode} />
          <select aria-label="Reading mode" value={mode} onChange={e => {
            clearSelection();
            setMode(e.target.value as PdfMode);
          }}>
            <option value="continuous">Continuous</option>
            <option value="single">Single page</option>
          </select>
        </label>
      </nav>
      <div className="tools">
        <button title="Select text" aria-label="Select text" aria-pressed={!box && input !== 'write'}
          onClick={() => { setBox(false); setInput('read'); }}>
          <Icon name="text" />
        </button>
        <button title="Handwriting" aria-label="Handwriting mode" aria-pressed={input === 'write' && !box}
          onClick={() => { clearSelection(); setBox(false); setInput(input === 'write' && !box ? 'read' : 'write'); }}>
          <Icon name="pen" />
        </button>
        <button title="Draw box" aria-label="Draw box" aria-pressed={box}
          onClick={() => { clearSelection(); setBox(!box); }}><Icon name="box" /></button>
        <span className="divider" />
        <button className="notes-link" popoverTarget="notes" aria-label={'Notes (' + visible.length + ')'} title="Notes">
          <Icon name="notes" /><span>Notes</span>{!!visible.length && <small>{visible.length}</small>}
        </button>
      </div>
    </header>
    <InkTools key={group + reload} source={source} mode={box ? 'read' : input} layer={ink} group={group}
      notes={notes} setNotes={setNotes} page={page} zoom={zoom} setZoom={setZoom}/>
    {status === 'Conflict' && <p role="alert">A newer version was saved in another window. Copy your unsaved comments before reloading.</p>}
    {status === 'Not saved' && <button className="retry-mobile" onClick={flush}>Not saved · Retry</button>}
    <div className="layout">
      <div className="paper" ref={paper}>
        <PdfViewer key={attempt} source={source} documentId={documentId} page={page} mode={mode} zoom={zoom}
          pageOverlay={ink.mount}
          onPageChange={setPage} onOutline={setSections} detectHeadings
          onViewChange={view => {
            const part = view.visible.find(p => p.page === view.page);
            if (part) setReadingLine(part.top + (part.bottom - part.top) / 4);
          }}
          annotations={pending ? [...visible, pending] : visible} activeId={active?.id} tool={box ? 'box' : 'select'}
          onLoad={pages => { setCount(pages); if (page > pages) setPage(1); }}
          onLoadingChange={setLoading}
          onPageReady={finishJump}
          onSelectionChange={selection.change} onBox={addBox} onActivate={id => { clearSelection(); setActive(id); }} />
        <LoadingIndicator state={loading} retry={() => {
          clearSelection();
          setAttempt(value => value + 1);
        }} />
      </div>
      <aside ref={aside} id="notes" popover="auto" aria-label="Notes">
        <div className="notes-heading">
          <h2>Notes</h2>
          <label className="picker">Set {group}<Icon name="down" />
            <select aria-label="Comment set" value={group} onChange={e => {
              clearSelection();
              setGroup(e.target.value);
            }}><option>A</option><option>B</option></select>
          </label>
          <button aria-label="Close notes" popoverTarget="notes" popoverTargetAction="hide"><Icon name="close" /></button>
        </div>
        {!visible.length && <p>{box ? 'Drag over a region of the page to mark it.' : 'Select text or draw a box to add a note.'}</p>}
        {visible.map(note => {
          const { id, anchor } = note;
          const messages = conversation(note);
          const last = messages.slice().reverse().find(message => message.kind !== 'mock');
          return <section key={id} data-current={id === activeId}>
            <button className="quote" onClick={() => navigate(anchor.page, 0, id)}>
              <span>p. {anchor.page} · {anchor.kind === 'highlight' ? anchor.quote : 'Box'}</span>
              {(last || note.draft) && <span className="snippet">
                <b>{note.draft ? 'Draft' : last?.kind === 'question' ? 'Question' : 'Comment'}</b>
                {note.draft || last?.text}
              </span>}
              {messages.length > 1 && <small>{messages.length} messages</small>}
            </button>
          </section>;
        })}
      </aside>
    </div>
    {active && <Composer key={active.id} note={active} paper={paper} save={save}
      dismiss={clearSelection} keep={() => {
        if (pending) save(pending);
        clearSelection();
      }} remove={() => {
        if (initial && (conversation(active).length || active.draft) &&
            !window.confirm('Delete this annotation and its conversation?')) return;
        if (!pending) setNotes(all => all.filter(n => n.id !== active.id));
        clearSelection();
      }} />}
  </>;
}

/** Load the bundled worksheet without involving the optional SQLite host. */
async function practiceSheet() {
  const response = await fetch(import.meta.env.BASE_URL + 'pen-practice.pdf');
  if (!response.ok) throw new Error('Practice sheet unavailable');
  return { source: new File([await response.blob()], 'pen-practice.pdf', { type: 'application/pdf' }),
    documentId: 'practice-v1' };
}

/** Start in file, practice, or private preview mode. Only the preview uses server storage. */
function Host() {
  const [file, setFile] = useState<{ source: File; documentId: string }>();
  const [initial, setInitial] = useState<Snapshot>();
  const [failed, setFailed] = useState(false);
  const persistent = !!document.querySelector('meta[name="annotate-mode"][content="sqlite"]');
  useEffect(() => {
    let active = true;
    if (persistent) void load().then(setInitial, () => setFailed(true));
    else if (new URLSearchParams(location.search).has('embed')) {
      void practiceSheet().then(sheet => {
        if (active) setFile(file => file ?? sheet);
      }, () => { if (active) setFailed(true); });
    }
    return () => { active = false; };
  }, [persistent]);
  if (persistent) return <main className="preview">
    {initial ? <Reader source="/document.pdf" documentId={initial.documentId} initial={initial} />
      : failed ? <div className="startup" role="alert">Unable to load saved notes.
        <button onClick={() => location.reload()}>Try again</button></div>
        : <div className="startup" role="status">Loading saved notes…</div>}
  </main>;
  return <main>
    <input id="open-file" type="file" hidden accept="application/pdf" onChange={e => {
      const source = e.target.files?.[0];
      if (source) setFile({ source, documentId: crypto.randomUUID() });
    }} />
    {file ? <Reader key={file.documentId} {...file} /> :
      <div className="startup">
        <button onClick={() => void practiceSheet().then(setFile, () => setFailed(true))}><Icon name="pen" /> Try handwriting</button>
        {failed && <p role="alert">Could not open the practice sheet.</p>}
        <button onClick={() => document.getElementById('open-file')?.click()}><Icon name="file" /> Open a PDF</button>
        <small>Notes last until you close this file.</small>
      </div>}
  </main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Host /></StrictMode>);
