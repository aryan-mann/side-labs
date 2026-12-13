import { Icon } from './icons';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { conversation, type Message, type Note } from './storage';

type ComposerProps = {
  note: Note;
  paper: RefObject<HTMLDivElement | null>;
  save: (note: Note) => void;
  keep: () => void;
  dismiss: () => void;
  remove: () => void;
};

function mockAnswer(note: Note) {
  const { anchor } = note;
  if (anchor.kind === 'box') return 'I’d compare the marked area on page ' + anchor.page + ' with its caption. What stands out to you?';
  const text = anchor.quote.replace(/\s+/g, ' ').trim();
  const phrase = text.length > 74 ? text.slice(0, 71).trimEnd() + '…' : text;
  return 'Let’s start with “' + phrase + '”. How would the argument change if we treated that as an assumption?';
}

export function Composer({ note, paper, save, dismiss, keep, remove }: ComposerProps) {
  const panel = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const [ask, setAsk] = useState(note.ask ?? note.question ?? false);
  const [answering, setAnswering] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const messages = conversation(note);
  const text = editing === null ? note.draft ?? '' : editText;

  // Position from the PDF mark, which survives focus changes and zoom.
  useLayoutEffect(() => {
    const element = panel.current!;
    const container = paper.current!;
    const viewport = window.visualViewport;
    function position() {
      const clip = container.getBoundingClientRect();
      const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
      const height = viewport?.height ?? innerHeight;
      const width = viewport?.width ?? innerWidth;
      const top = Math.max(y, clip.top), bottom = Math.min(y + height, clip.bottom);
      const rects = Array.from(container.querySelectorAll('[data-annotation-id="' + CSS.escape(note.id) + '"]'))
        .map(mark => mark.getBoundingClientRect())
        .filter(r => r.top < bottom && r.bottom > top && r.left < clip.right && r.right > clip.left);
      const line = rects.at(-1);
      // A software keyboard may temporarily cover the selected line.
      const typing = element.contains(document.activeElement) && height < innerHeight * .85;
      element.hidden = !line && !typing;
      if (element.hidden) return;
      element.style.maxHeight = Math.max(100, height - 20) + 'px';
      const margin = x + width - clip.right;
      const beside = line && margin >= 312;
      element.style.maxWidth = Math.max(0, beside ? margin - 28 : width - 16) + 'px';
      const w = element.offsetWidth, h = element.offsetHeight;
      if (beside) {
        element.style.left = clip.right + 14 + 'px';
        element.style.top = Math.max(top, Math.min(y + height - h - 8, line.top - 12)) + 'px';
        return;
      }
      const center = line ? line.left + line.width / 2 : clip.left + clip.width / 2;
      const above = Math.min(...rects.map(r => r.top)) - h - 10;
      const below = Math.max(...rects.map(r => r.bottom)) + 10;
      const fitsBelow = below + h <= y + height - 8;
      const moreRoomBelow = above < y + 8 && below - y < height / 2;
      const preferred = !line ? y + height - h - 10 : fitsBelow || moreRoomBelow ? below : above;
      element.style.left = Math.max(x + 8, Math.min(x + width - w - 8, center - w / 2)) + 'px';
      element.style.top = Math.max(y + 8, Math.min(y + height - h - 8, preferred)) + 'px';
    }
    position();
    if (matchMedia('(pointer: fine)').matches) input.current?.focus({ preventScroll: true });
    const resize = new ResizeObserver(position);
    resize.observe(element);
    resize.observe(container);
    const events = new AbortController();
    const options = { signal: events.signal };
    window.addEventListener('scroll', position, { ...options, capture: true });
    window.addEventListener('resize', position, options);
    viewport?.addEventListener('resize', position, options);
    viewport?.addEventListener('scroll', position, options);
    return () => { events.abort(); resize.disconnect(); };
  }, [note.id, paper]);

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!panel.current?.contains(event.target as Node)) dismiss();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (editing !== null) setEditing(null);
      else keep();
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [dismiss, keep, editing]);

  useLayoutEffect(() => {
    const el = history.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, answering]);

  useEffect(() => {
    if (!answering) return;
    const timer = setTimeout(() => setAnswering(false), 750);
    return () => clearTimeout(timer);
  }, [answering]);

  function submit() {
    const value = text.trim();
    if (!value || answering) return;
    if (editing !== null) {
      const updated = messages.map((m, i) => i === editing ? { ...m, text: value } : m);
      save({ ...note, messages: updated, comment: '' });
      setEditing(null);
    } else {
      const next: Message[] = [...messages, { kind: ask ? 'question' : 'comment', text: value }];
      if (ask) {
        // Save the pair together. Closing the popover only cancels the typing animation.
        next.push({ kind: 'mock', text: mockAnswer(note) });
        setAnswering(true);
      }
      save({ ...note, messages: next, comment: '', draft: '', ask });
    }
    input.current?.focus({ preventScroll: true });
  }

  function mode(value: boolean) {
    setAsk(value);
    if (note.draft) save({ ...note, ask: value });
    input.current?.focus({ preventScroll: true });
  }

  return <form ref={panel} className="composer" role="dialog" aria-label="Annotation thread"
    onSubmit={e => { e.preventDefault(); submit(); }}>
    {!!messages.length && <div className="thread" ref={history} role="log" aria-label="Messages">
      {messages.map((message, i) => {
        const waiting = answering && i === messages.length - 1;
        return <div key={i} className={'message ' + message.kind}>
          <div>{message.kind === 'mock' ? 'Mock AI' : message.kind === 'question' ? 'Question' : 'You'}
            {message.kind !== 'mock' && editing === null && <button type="button" title="Edit message"
              aria-label="Edit message" disabled={answering} onClick={() => {
                setEditing(i);
                setEditText(message.text);
                input.current?.focus({ preventScroll: true });
              }}><Icon name="edit" /></button>}
          </div>
          <p>{waiting ? 'Thinking…' : message.text}</p>
        </div>;
      })}
    </div>}
    <textarea ref={input} rows={1} aria-label={editing !== null ? 'Edit message' : ask ? 'Question' : 'Comment'}
      placeholder={ask ? 'Ask a question…' : messages.length ? 'Write a reply…' : 'Write a comment…'}
      value={text} onChange={e => {
        if (editing !== null) setEditText(e.target.value);
        else save({ ...note, draft: e.target.value, ask });
      }}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
      }}
      onCopy={e => {
        if (note.anchor.kind !== 'highlight' || text) return;
        e.clipboardData.setData('text/plain', note.anchor.quote);
        e.preventDefault();
      }} />
    <div className="actions">
      {editing === null ? <div className="modes" role="group" aria-label="Message type">
        <button type="button" aria-pressed={!ask} onClick={() => mode(false)}>Comment</button>
        <button type="button" aria-pressed={ask} onClick={() => mode(true)}>Question</button>
      </div> : <button type="button" onClick={() => setEditing(null)}>Cancel edit</button>}
      <button type="button" className="keep" title="Keep mark (Esc)"
        aria-label={note.anchor.kind === 'box' ? 'Keep box' : 'Keep highlight'} onClick={keep}>
        <Icon name="highlight" />
      </button>
      <button type="button" className="delete" title="Delete annotation" aria-label="Delete annotation" onClick={remove}>
        <Icon name="trash" />
      </button>
      <button type="submit" className="send" disabled={!text.trim() || answering}
        aria-label={editing !== null ? 'Save edit' : ask ? 'Send question' : 'Send comment'}
        title={editing !== null ? 'Save edit' : 'Send (Enter)'}>
        <Icon name="send" />
      </button>
    </div>
  </form>;
}
