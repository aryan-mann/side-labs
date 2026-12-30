import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { parseDocument, previewSource, resolveOptions, saveDocument } from '../document.js';
import type { ArtifactEditorProps, Board, DesignDiscussion, DesignPick, DocumentModel, Rect, Values } from '../types.js';
import { Canvas } from './Canvas.js';
import { Discussions, locate, targetLabel, useCommentDrafts, useDiscussions } from './Discussions.js';
import type { CommentDraft } from './Discussions.js';
import { Inspector } from './Inspector.js';
import type { Tab } from './Inspector.js';
import type { Definitions } from './Preview.js';
import { Icon, Tool } from './controls.js';
import { clamp, fit, identity, zoomAt } from './geometry.js';
import type { Camera, Size } from './geometry.js';
import './editor.css';

function read(source: string) {
  try {
    return { source, model: parseDocument(source), program: previewSource(source) };
  } catch (error) {
    return { source, error: String(error) };
  }
}

export function ArtifactEditor(props: ArtifactEditorProps) {
  const [doc, setDoc] = useState(() => read(props.source));
  const drafts = useCommentDrafts(doc.source);
  const [host, setHost] = useState({ source: props.source, pending: [] as string[] });
  const [error, setError] = useState('');
  // The host may batch or delay ordered echoes. An acknowledgement retires
  // earlier emissions too, so a subsequent undo to an old value still works.
  if (host.source !== props.source) {
    const ack = host.pending.lastIndexOf(props.source);
    setHost({ source: props.source, pending: ack < 0 ? [] : host.pending.slice(ack + 1) });
    if (ack < 0 && doc.source !== props.source) { setDoc(read(props.source)); setError(''); }
  }
  function emit(source: string) {
    if (!props.onChange) return;
    setHost(prev => ({ ...prev, pending: [...prev.pending, source].slice(-32) }));
    props.onChange(source);
  }
  function change(model: DocumentModel) {
    try {
      const source = saveDocument(doc.source, model);
      if (source === doc.source) return;
      setDoc({ source, model, program: doc.program! });
      setError('');
      emit(source);
    } catch (e) { setError(String(e)); }
  }
  if (!doc.model) return <div className="sld-editor"><div className="sld-error" role="alert">
    <strong>Couldn’t open this design</strong>{doc.error}
  </div></div>;
  // Setup-only structural edits can invalidate selection, live sessions and picks.
  // Titles, geometry and option values deliberately do not affect identity.
  const layout = doc.model.pages.map(page => page.boards.map(b => [b.id, b.component]));
  const key = JSON.stringify([doc.model.explicit, layout, doc.program]);
  return <Workspace key={key} {...props} drafts={drafts} program={doc.program} model={doc.model} change={change}
    error={error} dismiss={() => setError('')} />;
}

type WorkspaceProps = ArtifactEditorProps & {
  drafts: ReturnType<typeof useCommentDrafts>;
  program: string; model: DocumentModel; change(model: DocumentModel): void; error: string; dismiss(): void;
};

function Workspace({ program, drafts, model, change, runPreview, onPick, onPickingChange, picking, revealPick, error, dismiss,
  discussions, onDiscussionChange }: WorkspaceProps) {
  const comments = useDiscussions(onDiscussionChange);
  const canDiscuss = !!(discussions || onDiscussionChange);
  const threads = discussions ?? [];
  const creating = comments.drafts.get(null);
  const active = threads.find(t => t.id === comments.id);
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<string | undefined>(model.pages[0].boards[0].id);
  const [camera, setCamera] = useState<Camera>();
  const [panel, setPanel] = useState<boolean>();
  const [tab, setTab] = useState<Tab>(model.explicit ? 'Properties' : 'Options');
  const [tool, setTool] = useState<'select' | 'pan' | 'move' | 'interact'>('select');
  const [localPicking, setLocalPicking] = useState(false);
  const [retarget, setRetarget] = useState<CommentDraft>();
  const [reveal, setReveal] = useState<DesignPick>();
  const [definitions, setDefinitions] = useState<Record<string, Definitions>>({});
  const single = !model.explicit;
  const pageIndex = Math.min(page, model.pages.length - 1);
  const { boards, title } = model.pages[pageIndex];
  const selected = single ? boards[0] : boards.find(b => b.id === selection);
  const local = selected && Object.hasOwn(definitions, selected.id) ? definitions[selected.id] : {};
  const hasOptions = Object.keys(model.options).length + Object.keys(local).length > 0;
  const narrow = size.width < 760;
  const phone = size.width < 480;
  const isPicking = picking ?? localPicking;
  const interacting = tool === 'interact' && !isPicking;
  const moving = phone && !isPicking && tool === 'move';
  const hand = !interacting && !isPicking && (phone ? !moving : tool === 'pan');
  const comment = isPicking ? drafts.current?.pick : undefined;
  const visibleComment = useRef<DesignPick | undefined>(undefined);
  useLayoutEffect(() => {
    visibleComment.current = comment;
    return () => { visibleComment.current = undefined; };
  }, [comment]);
  const count = threads.length + drafts.parked.length;
  const hasThreads = count > 0;
  const reviewing = canDiscuss && (comments.open ?? !phone) && isPicking && !comment && !retarget && (hasThreads || !narrow);
  const showPanel = panel ?? (!narrow && (!single || hasOptions));
  const inspector = !isPicking && showPanel;
  // Temporarily hiding the inspector to pick must not move the target.
  const area = { width: size.width - (showPanel && !single && !narrow ? 332 : 0), height: size.height };
  const measured = !!(size.width && size.height);
  const view = single ? (phone && isPicking ? camera ?? identity : identity) : camera ?? fit(boards, area);
  const shared = useMemo(() => resolveOptions(model.options, model.values), [model.options, model.values]);

  useLayoutEffect(() => {
    const node = root.current!;
    const viewport = window.visualViewport;
    // Some mobile browsers move/resize only the visual viewport for the
    // keyboard. Keep the active sheet within the visible part of this editor.
    const inset = () => {
      const covered = viewport ? node.getBoundingClientRect().bottom - viewport.height - viewport.offsetTop : 0;
      node.style.setProperty('--sld-covered', `${clamp(covered, 0, node.clientHeight - 150)}px`);
    };
    const measure = () => { setSize({ width: node.clientWidth, height: node.clientHeight }); inset(); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    viewport?.addEventListener('resize', inset);
    viewport?.addEventListener('scroll', inset);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', inset);
      viewport?.removeEventListener('scroll', inset);
    };
  }, []);
  useEffect(() => {
    if (isPicking) {
      setTool('select');
      setReveal(undefined);
    } else {
      comments.setOpen(undefined);
      if (single) setCamera(undefined);
      if (canDiscuss) drafts.park();
      else if (drafts.current) drafts.remove(drafts.current.pick);
      setRetarget(undefined);
      comments.select(undefined);
    }
  }, [isPicking]);
  useEffect(() => {
    if (!measured) return;
    if (!revealPick) { setReveal(undefined); return; }
    const matches = (b: Board) => b.id === revealPick.boardId && b.component === revealPick.component;
    const index = model.pages.findIndex(p => p.boards.some(matches));
    const target = model.pages[index]?.boards.find(matches);
    if (!target) { setReveal(undefined); return; }
    setPage(index);
    setTool('select');
    setSelection(target.id);
    if (isPicking) pickMode(false);
    setReveal(revealPick);
    comments.setOpen(false);
    setCamera(fit([target], area));
    if (narrow || single) setPanel(false);
  }, [revealPick, measured]);

  function pickMode(next: boolean) {
    setReveal(undefined);
    setLocalPicking(next);
    onPickingChange?.(next);
  }
  function focusAnchor(index: number, board: Board) {
    setPage(index);
    select(board);
    const width = size.width - (narrow ? 0 : 332);
    setCamera(single ? undefined : fit([board], { width, height: size.height }));
  }
  function openThread(thread: DesignDiscussion) {
    if (!isPicking) pickMode(true);
    const location = locate(thread, model.pages);
    if (location) focusAnchor(location.index, location.board);
    setReveal(undefined);
    comments.select(thread.id);
    comments.setOpen(true);
  }
  function resume(draft: CommentDraft) {
    if (draft.source !== drafts.source) { setRetarget(draft); return; }
    const index = model.pages.findIndex(p => p.boards.some(b => b.id === draft.pick.boardId));
    const board = model.pages[index]?.boards.find(b => b.id === draft.pick.boardId);
    if (!board) return;
    focusAnchor(index, board);
    drafts.begin(draft.pick, draft);
  }
  async function saveComment(pick: DesignPick) {
    if (!pick.comment.trim() || creating?.saving) return;
    if (!await comments.save({ type: 'create', anchor: { ...pick, comment: pick.comment.trim() } })) return;
    // Completion belongs to this draft, not to a different thread or a
    // newly mounted file the user may have opened while awaiting the host.
    drafts.remove(pick);
    if (visibleComment.current !== pick) return;
    comments.select(undefined);
    comments.setOpen(undefined);
  }
  function select(board?: Board) {
    setSelection(board?.id);
    setReveal(undefined);
  }
  function patch(board: Board, updates: Partial<Board>) {
    const pages = model.pages.slice();
    pages[pageIndex] = { title, boards: boards.map(b => b.id === board.id ? { ...b, ...updates } : b) };
    change({ ...model, pages });
  }
  function move(board: Board, rect: Rect) {
    setCamera(view);
    patch(board, rect);
  }
  function changeTool(next: typeof tool) {
    if (isPicking) pickMode(false);
    setTool(next);
    setReveal(undefined);
  }
  function focusBoard(board: Board) {
    select(board);
    if (narrow) setPanel(false);
    setCamera(fit([board], area));
  }
  function zoom(target: number) {
    setCamera(zoomAt(view, area.width / 2, area.height / 2, target));
  }
  function done() {
    if (error) dismiss();
    else if (comment) {
      if (creating?.saving) return;
      drafts.remove(comment);
      comments.patch(null, { error: undefined });
      comments.setOpen(undefined);
    }
    else if (reveal) setReveal(undefined);
    else if (retarget) setRetarget(undefined);
    else if (reviewing && phone) comments.setOpen(false);
    else if (isPicking) pickMode(false);
    else if (tool !== 'select') setTool('select');
    else if (inspector) setPanel(false);
    else if (!single) select();
    root.current?.focus({ preventScroll: true });
  }
  const marker = comment ?? reveal;
  const target = marker && boards.find(b => b.id === marker.boardId);
  const right = marker && target ? (marker.x + marker.width + (single ? 0 : target.x)) * view.zoom + view.x : 0;
  const top = marker && target ? (marker.y + (single ? 0 : target.y)) * view.zoom + view.y : 0;
  const room = isPicking ? size.width : area.width;
  const left = right - (marker?.width ?? 0) * view.zoom;
  const beside = right + 294 <= room || left >= 294;
  const anchorX = right + 294 <= room ? right + 12 : left >= 294 ? left - 286 : left;
  const anchorY = beside ? top : top > size.height / 2 ? top - 184 : top + (marker?.height ?? 0) * view.zoom + 12;
  const popoverTop = clamp(anchorY, 8, size.height - 224);
  const picker = <Tool icon="pick" title="Pick an element" aria-pressed={isPicking} onClick={() => pickMode(!isPicking)} />;
  const togglePanel = <Tool icon="settings" title="Inspector" aria-pressed={inspector} onClick={() => {
    if (isPicking) pickMode(false);
    comments.setOpen(false);
    setPanel(!inspector);
  }} />;
  const showCount = phone && canDiscuss && isPicking && hasThreads && !retarget && !comment;
  const fitTool = <Tool icon="fit" title="Fit all" onClick={() => setCamera(undefined)} />;
  const sheet = phone && (reviewing || inspector || !!marker);
  function closeSheet() {
    if (comment) {
      if (creating?.saving) return;
      if (canDiscuss) drafts.park();
      else drafts.remove(comment);
      comments.setOpen(false);
    } else if (reveal) setReveal(undefined);
    else if (reviewing) comments.setOpen(false);
    else setPanel(false);
  }
  return <div className="sld-editor" data-single={single} ref={root} tabIndex={-1} onKeyDown={e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (canDiscuss && comment?.comment) pickMode(false);
      else done();
    }
  }}>
    <Canvas blocked={sheet} phone={phone} threads={moving || retarget || (isPicking && !phone && !reviewing) ? [] : threads} openThread={openThread} commenting={!!comment} single={single} boards={boards} selected={selected} camera={view} setCamera={setCamera}
      hand={hand} picking={isPicking && !comment} interacting={interacting} marker={marker ?? (reviewing && active && locate(active, model.pages) ? active.anchor : undefined)}
      source={program} runPreview={runPreview} shared={shared} select={select} move={move} focusBoard={focusBoard}
      options={(id, defs) => setDefinitions(all => ({ ...all, [id]: defs }))}
      pick={hit => {
        comments.patch(null, { error: undefined });
        comments.select(undefined);
        setSelection(hit.boardId);
        drafts.begin(hit, retarget);
        setRetarget(undefined);
      }} />
    {!single && <label inert={sheet} className="sld-page" title={title}>
      <span>{pageIndex + 1}</span><strong>{title}</strong>{model.pages.length > 1 && <><Icon name="down" />
        <select aria-label="Page" value={pageIndex} onChange={e => {
          const next = +e.target.value;
          if (comment) pickMode(false);
          setPage(next); select(model.pages[next].boards[0]); setCamera(undefined);
        }}>{model.pages.map((p, i) => <option key={i} value={i}>{p.title}</option>)}</select></>}
    </label>}
    {(!single || showCount) && <div inert={sheet} className="sld-actions">
      {showCount && <button type="button" className="sld-count" aria-label="Show comments" aria-description={`${count} comments and drafts`} aria-expanded={reviewing}
        onClick={() => { comments.select(undefined); comments.setOpen(true); }}>
        <Icon name="pick" />{count > 99 ? '99+' : count}
      </button>}
      {!single && togglePanel}
    </div>}
    <div inert={sheet} className="sld-dock sld-float" role="group" aria-label="Canvas tools" data-offset={!single && showPanel}>
      {single ? <>{picker}{phone && isPicking && fitTool}{togglePanel}</> : <>
        {phone ? <>
          <Tool icon="hand" title="Pan" aria-pressed={hand} onClick={() => changeTool('select')} />
          <Tool icon="move" title="Move boards" aria-pressed={moving} onClick={() => changeTool(moving ? 'select' : 'move')} />
        </> : <>
          <Tool icon="select" title="Select" aria-pressed={!isPicking && !hand && !interacting} onClick={() => changeTool('select')} />
          <Tool icon="hand" title="Pan" aria-pressed={hand} onClick={() => changeTool('pan')} />
        </>}
        <Tool icon="interact" title="Interact" aria-pressed={interacting} onClick={() => changeTool(interacting ? 'select' : 'interact')} />
        {picker}<i />
        {!phone && <><Tool icon="minus" title="Zoom out" onClick={() => zoom(view.zoom / 1.25)} />
        <button type="button" className="sld-percent" title="Actual size" onClick={() => zoom(1)}>{Math.round(view.zoom * 100)}%</button>
        <Tool icon="plus" title="Zoom in" onClick={() => zoom(view.zoom * 1.25)} />
        </>}{fitTool}
      </>}
    </div>
    {retarget && isPicking && <div className="sld-retarget sld-float" role="status">Pick a new target for your draft</div>}
    {sheet && <div className="sld-scrim" onClick={closeSheet} />}
    {reviewing && <Discussions state={comments} threads={threads} pages={model.pages} openThread={openThread}
      drafts={drafts} resume={resume} />}
    {inspector && <Inspector model={model} boards={boards} selected={selected} tab={tab} setTab={setTab}
      local={local} close={() => setPanel(false)} select={focusBoard} setShared={(values: Values) => change({ ...model, values })}
      patch={updates => {
        if (!selected) return;
        if (!updates.options && updates.title === undefined) setCamera(view);
        patch(selected, updates);
      }} />}
    {marker && target && <form className="sld-comment sld-float" style={phone ? undefined : { left: clamp(anchorX, 8, room - 282), top: popoverTop, maxHeight: size.height - popoverTop - 8 }}
      onSubmit={e => {
        e.preventDefault();
        if (!comment || creating?.saving) return;
        if (onDiscussionChange) { void saveComment(comment); return; }
        drafts.remove(comment);
        comments.patch(null, { error: undefined });
        pickMode(false);
        setReveal(comment);
        onPick?.(comment);
      }}>
      <div className="sld-heading"><strong>{targetLabel(marker)}</strong><Tool icon="close" title="Close comment" disabled={creating?.saving} onClick={done} /></div>
      {comment ? <><textarea autoFocus disabled={creating?.saving} maxLength={onDiscussionChange ? 4000 : undefined} placeholder="Add a comment…" aria-label="Comment" value={comment.comment}
        onChange={e => drafts.begin({ ...comment, comment: e.target.value })} onKeyDown={e => {
          if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          e.currentTarget.form?.requestSubmit();
        }} />
        {creating?.error && <p role="alert">{creating.error}</p>}
        <div className="sld-submit">
          {onDiscussionChange
            ? <button type="submit" disabled={creating?.saving || !comment.comment.trim()}>Save comment</button>
            : <button type="submit">Add pick</button>}
        </div></> : marker.comment && <p>{marker.comment}</p>}
    </form>}
    {error && <div role="alert" className="sld-alert sld-float">{error}<Tool icon="close" title="Dismiss" onClick={dismiss} /></div>}
  </div>;
}
