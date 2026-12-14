import { useEffect, useRef, useState } from 'react';
import type { PdfAnnotation } from '@side-labs/annotate';
import type { InkMark } from '@side-labs/annotate/ink';

export type Message = { kind: 'comment' | 'question' | 'mock'; text: string };
export type Note = PdfAnnotation<string> & {
  set: string;
  question?: boolean;
  messages?: Message[];
  draft?: string;
  ask?: boolean;
};

// Existing SQLite records store one editable comment or question.
export function conversation(note: Note): Message[] {
  return note.messages ?? (note.comment ? [{ kind: note.question ? 'question' : 'comment', text: note.comment }] : []);
}
export type InkNote = InkMark & { set: string; comment: '' };
export type RecordItem = Note | InkNote;
export type Snapshot = { documentId: string; revision: number; notes: RecordItem[]; name: string };

export async function load(): Promise<Snapshot> {
  const response = await fetch('/api/notes', { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not open saved notes');
  return response.json();
}

// Keep one request in flight. Later keystrokes supersede pending snapshots.
export function useNotes(initial?: Snapshot) {
  const [notes, setNotes] = useState<RecordItem[]>(initial?.notes ?? []);
  const [reload, setReload] = useState(0);
  const [status, setStatus] = useState('Saved');
  const state = useRef({
    revision: initial?.revision ?? 0,
    saved: notes,
    current: notes,
    busy: false,
    conflict: false,
  }).current;

  async function flush() {
    if (!initial || state.busy || state.conflict || state.saved === state.current) return;
    const snapshot = state.current;
    state.busy = true;
    setStatus('Saving…');
    try {
      const response = await fetch('/api/notes', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentId: initial.documentId, revision: state.revision, notes: snapshot }),
      });
      if (response.status === 409) {
        state.conflict = true;
        setStatus('Conflict');
        return;
      }
      if (!response.ok) throw new Error();
      state.revision = (await response.json()).revision;
      state.saved = snapshot;
      if (state.current === snapshot) setStatus('Saved');
    } catch {
      setStatus('Not saved');
    } finally {
      state.busy = false;
    }
    if (state.current !== snapshot) void flush();
  }

  useEffect(() => {
    if (!initial) return;
    state.current = notes;
    if (notes === state.saved || state.conflict) return;
    setStatus('Saving…');
    const timer = window.setTimeout(flush, 260);
    return () => clearTimeout(timer);
  }, [notes, initial]);

  useEffect(() => {
    if (!initial) return;
    function warn(e: BeforeUnloadEvent) {
      if (state.current !== state.saved) e.preventDefault();
    }
    async function refresh() {
      if (document.hidden) { void flush(); return; }
      if (state.current !== state.saved) return;
      try {
        const latest = await load();
        if (latest.documentId === initial?.documentId && latest.revision > state.revision &&
            state.current === state.saved) {
          state.revision = latest.revision;
          state.saved = state.current = latest.notes;
          setNotes(latest.notes);
          setReload(value => value + 1);
        }
      } catch { /* The next write still checks the server revision. */ }
    }
    window.addEventListener('beforeunload', warn);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [initial]);
  return { notes, setNotes, status, flush, reload };
}
