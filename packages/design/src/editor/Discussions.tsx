import { useEffect, useRef, useState } from 'react';
import type { DesignDiscussion, DesignPick, DiscussionChange, HostProps, Page } from '../types.js';
import { Tool } from './controls.js';

export function targetLabel(pick: DesignPick) {
  const id = pick.designId?.trim() || pick.elementId?.trim();
  return pick.designTitle?.trim() || (id ? `${pick.tag}#${id}` : pick.tag);
}

// Use both parts of the identity. A reused ID in a newer document may point
// at a different component. Outdated comments remain readable in the list.
export function locate(thread: DesignDiscussion, pages: Page[]) {
  if (thread.outdated) return;
  for (const [index, page] of pages.entries()) {
    const board = page.boards.find(b => b.id === thread.anchor.boardId && b.component === thread.anchor.component);
    if (board) return { index, board };
  }
}

export type CommentDraft = { pick: DesignPick; source: string };

// Keep parked text outside the keyed preview workspace. The private source
// snapshot is comparison-only; never include it in the host change payload.
export function useCommentDrafts(source: string) {
  const [current, setCurrent] = useState<CommentDraft>();
  const [parked, setParked] = useState<CommentDraft[]>([]);
  function park() {
    if (current?.pick.comment.trim()) setParked(prev => [...prev, current]);
    setCurrent(undefined);
  }
  if (current && current.source !== source) park();
  function begin(pick: DesignPick, previous?: CommentDraft) {
    if (previous) setParked(prev => prev.filter(d => d !== previous));
    setCurrent({ pick: previous ? { ...pick, comment: previous.pick.comment } : pick, source });
  }
  function remove(pick: DesignPick) {
    setCurrent(d => d?.pick === pick ? undefined : d);
    setParked(prev => prev.filter(d => d.pick !== pick));
  }
  return { source, current, parked, begin, park, remove };
}

type Draft = { reply?: string; error?: string; saving?: boolean };

// The host owns messages. Only drafts and pending mutations live in the editor,
// keyed by thread (null for a new comment), not by the currently visible page.
export function useDiscussions(change: HostProps['onDiscussionChange']) {
  const [open, setOpen] = useState<boolean>();
  const [id, select] = useState<string>();
  const [drafts, setDrafts] = useState(new Map<string | null, Draft>());
  const pending = useRef(new Set<string | null>());
  function patch(key: string | null, patch: Draft) {
    setDrafts(prev => new Map(prev).set(key, { ...prev.get(key), ...patch }));
  }
  async function save(action: DiscussionChange) {
    const key = action.type === 'create' ? null : action.id;
    if (!change || pending.current.has(key)) return false;
    pending.current.add(key);
    patch(key, { saving: true, error: undefined });
    try {
      await change(action);
      patch(key, action.type === 'reply' ? { saving: false, reply: '' } : { saving: false });
      return true;
    } catch (e) {
      patch(key, { saving: false, error: e instanceof Error ? e.message : 'Could not save. Please try again.' });
      return false;
    } finally { pending.current.delete(key); }
  }
  return { open, setOpen, id, select, drafts, patch, save, editable: !!change };
}

type PanelProps = {
  state: ReturnType<typeof useDiscussions>; threads: DesignDiscussion[]; pages: Page[];
  openThread(thread: DesignDiscussion): void;
  drafts: ReturnType<typeof useCommentDrafts>; resume(draft: CommentDraft): void;
};

export function Discussions({ state, threads, pages, openThread, drafts, resume }: PanelProps) {
  const thread = threads.find(t => t.id === state.id);
  const draft = thread && state.drafts.get(thread.id);
  const reply = draft?.reply?.trim() ?? '';
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = thread ? scroll.current.scrollHeight : 0;
  }, [thread?.id, thread?.messages.length]);
  return <aside aria-label="Comments" className="sld-discussions sld-panel sld-float">
    <div className="sld-tabs">
      {thread && <Tool title="Back to comments" icon="back" onClick={() => state.select(undefined)} />}
      <strong>{thread ? thread.anchor.boardTitle : 'Comments'}</strong>
      <Tool title="Close comments" icon="close" onClick={() => state.setOpen(false)} />
    </div>
    {!thread ? <div className="sld-scroll sld-threads" ref={scroll}>
      {drafts.parked.map((draft, i) => <button key={i} type="button" disabled={state.drafts.get(null)?.saving} onClick={() => resume(draft)}>
        <span><strong>Resume draft · {targetLabel(draft.pick)}</strong><span>{draft.pick.comment}</span>
          {draft.source !== drafts.source && <small>Design changed · Choose a new target</small>}</span>
      </button>)}
      {!threads.length && !drafts.parked.length && <p className="sld-empty">No comments yet.{state.editable && ' Pick an element to comment on it.'}</p>}
      {threads.map((t, i) => <button type="button" key={t.id} data-discussion={t.id} onClick={() => openThread(t)}>
        <span className="sld-index" data-muted={t.resolved || !locate(t, pages)}>{i + 1}</span>
        <span><strong>{targetLabel(t.anchor)} · {t.anchor.boardTitle}</strong>
          <span>{t.messages[0]?.body ?? t.anchor.comment}</span>
          <small>{t.resolved ? 'Resolved' : 'Open'}{!locate(t, pages) && ' · Outdated'}
            {t.messages.length > 1 && ` · ${t.messages.length - 1} ${t.messages.length === 2 ? 'reply' : 'replies'}`}
            {state.drafts.get(t.id)?.reply && ' · Draft'}</small></span>
      </button>)}
    </div> : <>
      <div className="sld-scroll sld-messages" ref={scroll}>
        <div className="sld-anchor">{thread.resolved && 'Resolved · '}{targetLabel(thread.anchor)}</div>
        {!locate(thread, pages) && <p className="sld-empty">Outdated · This location no longer matches the current preview.</p>}
        {thread.messages.map((message, i) => <article key={i}>
          <strong>{message.author === 'user' ? 'You' : 'Assistant'}</strong>
          <time>{new Date(message.createdAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</time>
          <p>{message.body}</p>
        </article>)}
      </div>
      <div className="sld-response">
        {draft?.error && <p role="alert">{draft.error}</p>}
        {state.editable && !thread.resolved && <textarea maxLength={4000} aria-label="Reply" placeholder="Write a reply…" value={draft?.reply ?? ''}
          disabled={draft?.saving} onChange={e => state.patch(thread.id, { reply: e.target.value })} />}
        <div>
          {state.editable && <button type="button" disabled={draft?.saving} onClick={() => state.save({ type: 'resolve', id: thread.id, resolved: !thread.resolved })}>
            {thread.resolved ? 'Reopen' : 'Resolve'}</button>}
          {state.editable && !thread.resolved && <button type="button" className="sld-primary" disabled={draft?.saving || !reply}
            onClick={() => state.save({ type: 'reply', id: thread.id, body: reply })}>Reply</button>}
        </div>
      </div>
    </>}
  </aside>;
}
