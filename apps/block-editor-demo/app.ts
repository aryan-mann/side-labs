import { createBlockEditor } from '@side-labs/block-editor';
import type { EditorCommand } from '@side-labs/block-editor';
import { mountDocument, validateDocument } from '@side-labs/block-editor/document';
import type { DocumentNode } from '@side-labs/block-editor/document';
import '@side-labs/block-editor/style.css';
import { mediaRegistry as registry } from '@side-labs/block-editor/media';
import '@side-labs/block-editor/media.css';
import { coastalDocument, exampleDocument, layoutDocument, longDocument, writingDocument } from './fixtures.js';
import './style.css';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const slot = 'side-labs.block-editor.demo.v1';
const appearance = get<HTMLSelectElement>('appearance');
const appearanceSlot = `${slot}.appearance`;
const applyAppearance = (value: string | null) => {
  const mode = value === 'light' || value === 'dark' ? value : 'system';
  document.documentElement.dataset.theme = mode;
  appearance.value = mode;
  return mode;
};
try { applyAppearance(localStorage.getItem(appearanceSlot)); } catch { applyAppearance(null); }
appearance.addEventListener('change', () => {
  const mode = applyAppearance(appearance.value);
  try { localStorage.setItem(appearanceSlot, mode); } catch { /* The theme still applies for this page. */ }
});

const mount = get('editor');
const status = get('status');
const transfer = get<HTMLTextAreaElement>('transfer');
const format = get<HTMLSelectElement>('format');
const snippetSlot = `${slot}.snippets`;
const draftSlot = `${slot}.draft`;
const outline = get('outline');
const snippetPicker = get<HTMLSelectElement>('snippet-picker');
const snippetName = get<HTMLInputElement>('snippet-name');
const draftEnabled = get<HTMLInputElement>('draft-enabled');
let scheduled = 0;
let draftTimer: ReturnType<typeof setTimeout> | undefined;
const embedded = new URLSearchParams(location.search).has('embed');
document.documentElement.classList.toggle('embedded', embedded);
const editor = createBlockEditor(mount, { document: embedded ? coastalDocument() : exampleDocument(), registry, onDocumentChange(change) { queueRefresh(change.source === 'edit'); } });
let reader: ReturnType<typeof mountDocument> | undefined;
const say = (message: string, error = false) => { status.textContent = message; status.classList.toggle('error', error); };
const click = (id: string, run: () => unknown) => get(id).addEventListener('click', async () => {
  try { await run(); } catch (error) { say(error instanceof Error ? error.message : String(error), true); }
});
const measure = <T,>(label: string, action: () => T): T => {
  const start = performance.now(); const result = action(); performance.measure(label, { start, end: performance.now() }); return result;
};
document.querySelectorAll<HTMLButtonElement>('.toolbar button').forEach(button => {
  // A mouse click must not collapse a selected text range before a mark command.
  button.addEventListener('mousedown', e => e.preventDefault());
  if (button.dataset.command) button.addEventListener('click', () => {
    if (!editor.command(button.dataset.command as EditorCommand)) say('That command cannot apply at the current selection.'); else say('');
  });
});
click('undo', () => say(editor.undo() ? 'Undid edit.' : 'Nothing to undo.'));
click('redo', () => say(editor.redo() ? 'Redid edit.' : 'Nothing to redo.'));
for (const [id, direction] of [['move-up', -1], ['move-down', 1]] as const) click(id, () => {
  say(editor.moveBlock(direction) ? 'Moved block.' : 'Block is already at that edge.'); editor.focus();
});
click('save', () => { localStorage.setItem(slot, JSON.stringify(editor.getDocument())); say('Saved in this browser.'); });
click('load', () => {
  const data = localStorage.getItem(slot);
  if (data === null) { say('Nothing saved yet.'); return; }
  editor.setDocument(JSON.parse(data)); say('Loaded the saved document.');
});
click('writing-sample', () => { editor.setDocument(writingDocument()); say('Writing blocks loaded.'); });
click('layout-sample', () => { editor.setDocument(layoutDocument()); say('Media and layouts loaded.'); });
click('sample', () => { editor.setDocument(exampleDocument()); say('Example loaded.'); });
click('long-post', () => {
  const fixture = longDocument();
  measure('ble:load-long', () => editor.setDocument(fixture)); say('Long post loaded (600 top-level blocks).');
});
click('preview', () => {
  reader?.destroy();
  reader = measure('ble:render-snapshot', () => mountDocument(editor.getDocument(), { registry }));
  get('preview-content').replaceChildren(reader.element); get('preview-panel').hidden = false; say('Read-only snapshot rendered.');
});
click('close-preview', () => { get('preview-panel').hidden = true; reader?.destroy(); reader = undefined; });
click('export', async () => {
  const mode = format.value;
  if (mode === 'json') {
    transfer.value = measure('ble:export-json', () => JSON.stringify(editor.getDocument(), null, 2)); say('Exported JSON.'); return;
  }
  const snapshot = editor.getDocument();
  const { exportMarkdown } = await import('@side-labs/block-editor/interchange');
  const result = exportMarkdown(snapshot, { mode: mode === 'mdx' ? mode : 'markdown', registry });
  const message = result.diagnostics.map(d => d.message).join(' ');
  if (result.ok) { transfer.value = result.value; say(`Exported ${mode === 'mdx' ? 'restricted MDX' : 'Markdown'}. ${message}`.trim()); }
  else say(message, true);
});
click('import', async () => {
  const mode = format.value;
  const source = transfer.value;
  if (mode === 'json') { editor.setDocument(JSON.parse(source)); say('Imported JSON.'); return; }
  const { importMarkdown } = await import('@side-labs/block-editor/interchange');
  const result = importMarkdown(source, { mode: mode === 'mdx' ? mode : 'markdown', registry });
  const message = result.diagnostics.map(d => `${d.line ? `Line ${d.line}: ` : ''}${d.message}`).join(' ');
  if (result.ok) { editor.setDocument(result.value); say(`Imported document. ${message}`.trim()); } else say(message, true);
});

function refreshOutline() {
  scheduled = 0;
  const entries = editor.getOutline();
  const current = outline.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.index : undefined;
  const list = document.createElement('ol');
  for (const { index, level, text } of entries) {
    const row = document.createElement('li'); row.className = `outline-level-${level}`;
    const button = document.createElement('button'); button.type = 'button'; button.dataset.index = String(index);
    button.textContent = text.trim() || `Untitled heading ${level}`;
    button.addEventListener('click', () => { editor.jumpToBlock(index); });
    row.append(button); list.append(row);
  }
  if (!entries.length) {
    const empty = document.createElement('p'); empty.textContent = 'Add a heading to start the outline.';
    outline.replaceChildren(empty);
  } else {
    outline.replaceChildren(list);
    if (current !== undefined) list.querySelector<HTMLElement>(`[data-index="${Number(current)}"]`)?.focus({ preventScroll: true });
  }
}
function queueRefresh(dirty: boolean) {
  if (!scheduled) scheduled = requestAnimationFrame(refreshOutline);
  if (!dirty) { clearTimeout(draftTimer); return; }
  if (draftEnabled.checked) {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(writeDraft, 400);
  }
}
function writeDraft() {
  if (!draftEnabled.checked) return;
  try { localStorage.setItem(draftSlot, JSON.stringify(editor.getDocument())); }
  catch { say('Could not write the local recovery copy.', true); }
}
draftEnabled.addEventListener('change', () => {
  if (draftEnabled.checked) { writeDraft(); say('Local draft recovery is on for this session.'); }
  else { clearTimeout(draftTimer); say('Draft recovery off. The last copy stays until you clear it.'); }
});
window.addEventListener('pagehide', writeDraft);
click('restore-draft', () => {
  const raw = localStorage.getItem(draftSlot);
  if (!raw) { say('No recovery copy in this browser.'); return; }
  editor.setDocument(JSON.parse(raw)); say('Restored local draft.');
});
click('clear-draft', () => {
  clearTimeout(draftTimer); draftEnabled.checked = false; localStorage.removeItem(draftSlot); say('Cleared local draft and turned recovery off.');
});
type Snippet = { name: string; blocks: DocumentNode[] };
function loadSnippets(): Snippet[] {
  const raw = localStorage.getItem(snippetSlot);
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length > 40) throw new Error('Invalid snippet collection.');
  return parsed.map((entry: { name?: unknown; blocks?: unknown }) => {
    if (!entry || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 60) throw new Error('Invalid snippet name.');
    const validated = validateDocument({ version: 3, doc: { type: 'doc', content: entry.blocks } }, registry);
    return { name: entry.name, blocks: validated.doc.content! };
  });
}
function refreshSnippets(snippets: Snippet[], choice?: string) {
  snippetPicker.replaceChildren(...snippets.map(({ name }) => new Option(name, name)));
  if (choice) snippetPicker.value = choice;
  snippetPicker.disabled = !snippets.length;
  (get('insert-snippet') as HTMLButtonElement).disabled = (get('delete-snippet') as HTMLButtonElement).disabled = !snippets.length;
}
click('save-snippet', () => {
  const name = snippetName.value.trim();
  if (!name) { say('Give the snippet a name.', true); return; }
  const snippets = loadSnippets();
  if (snippets.some(item => item.name === name)) { say('That name already exists. Choose another name or delete the saved snippet first.', true); return; }
  if (snippets.length >= 40) { say('This browser has reached its 40-snippet limit.', true); return; }
  snippets.push({ name, blocks: editor.captureBlocks() });
  localStorage.setItem(snippetSlot, JSON.stringify(snippets)); refreshSnippets(snippets, name); say('Saved snippet in this browser.');
});
click('insert-snippet', () => {
  const selected = loadSnippets().find(item => item.name === snippetPicker.value);
  if (!selected) return;
  editor.insertBlocks(selected.blocks); say('Inserted a copy below the selected block.');
});
click('delete-snippet', () => {
  const selected = snippetPicker.value;
  const remaining = loadSnippets().filter(item => item.name !== selected);
  localStorage.setItem(snippetSlot, JSON.stringify(remaining)); refreshSnippets(remaining); say('Deleted the saved snippet. Existing document copies are unchanged.');
});
refreshOutline();
try { refreshSnippets(loadSnippets()); } catch { refreshSnippets([]); }
