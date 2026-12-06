import { baseKeymap, setBlockType, toggleMark } from 'prosemirror-commands';
import { closeHistory, history, redo, undo, redoDepth, undoDepth } from 'prosemirror-history';
import { inputRules, textblockTypeInputRule, undoInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import { Fragment, Slice } from 'prosemirror-model';
import type { Node as PMNode } from 'prosemirror-model';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { EditorState, NodeSelection, Selection, TextSelection, Plugin } from 'prosemirror-state';
import type { Command, Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { documentVersion, emptyDocument, getVisualSpec, validateDocument, validateLinkHref, validateVisualProps } from './document.js';
import type { BlockDocument, DocumentNode, Registry } from './document.js';
import { schema } from './schema.js';
import { readClipboardHTML } from './clipboard.js';
import { floatingSurface, virtualAnchor } from './floating.js';
import { createReorderPreview } from './reorder-preview.js';
export type { BlockDocument, Registry, VisualBlockSpec, VisualRenderContext, VisualInputContext, VisualInspectorContext } from './document.js';

export type EditorCommand = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'bulletList' | 'orderedList' | 'blockquote' | 'callout' | 'taskList' | 'codeBlock' | 'table' | 'toggle' | 'columns2' | 'columns3' | 'bold' | 'italic' | 'code' | `visual:${string}`;
/** Local snapshot for host actions. Mutation methods return false if the source document changed. */
export type SelectionContext = {
  text: string;
  replaceText: (text: string) => boolean;
  insertBlocksBelow: (blocks: unknown) => boolean;
};
export type SelectionAction = { label: string; run: (context: SelectionContext) => void | Promise<void> };
export type DocumentChange = {
  source: 'edit' | 'load';
  /** Fresh validated snapshot for this event, even after another edit or teardown. */
  getDocument: () => BlockDocument;
};
export type EditorSelectionState = {
  from: number; to: number; activeBlock: number; marks: readonly string[];
  canUndo: boolean; canRedo: boolean;
};
export type EditorOptions = {
  document?: BlockDocument;
  registry?: Registry;
  onChange?: (document: BlockDocument) => void;
  onStateChange?: () => void;
  /** Use source === 'edit' to mark a host draft dirty; setDocument reports 'load'. */
  onDocumentChange?: (change: DocumentChange) => void;
  onSelectionChange?: (state: EditorSelectionState) => void;
  /** Disable built-in affordances without disabling commands or document semantics. */
  ui?: false | { slashMenu?: boolean; selectionToolbar?: boolean; blockHandle?: boolean; visualControls?: boolean };
  label?: string;
  placeholder?: string;
  selectionActions?: readonly SelectionAction[];
  /** Set false to use plain-text paste only. */
  formattedPaste?: boolean;
};

const { paragraph, heading, list_item, bullet_list, ordered_list, blockquote, callout, code_block, task_list, task_item, visual, hard_break, table, table_row, table_cell, table_header, toggle, toggle_summary, toggle_body, columns, column } = schema.nodes;
const { link, strong, em, code } = schema.marks;
function convertToCode(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  let safe = true;
  state.doc.nodesBetween(state.selection.from, state.selection.to, node => {
    if (node.isTextblock && !code_block.validContent(node.content)) safe = false;
  });
  return safe && setBlockType(code_block)(state, dispatch);
}
const textCommands = {
  paragraph: setBlockType(paragraph),
  heading1: setBlockType(heading, { level: 1 }),
  heading2: setBlockType(heading, { level: 2 }),
  heading3: setBlockType(heading, { level: 3 }),
  blockquote: setBlockType(blockquote), callout: setBlockType(callout), codeBlock: convertToCode,
  bold: toggleMark(strong), italic: toggleMark(em), code: toggleMark(code),
};
function listCommand(type: typeof bullet_list): Command {
  return (state, dispatch) => {
    const { $from, $to } = state.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (node.type !== bullet_list && node.type !== ordered_list) continue;
      if ($to.depth < depth || $to.node(depth) !== node || $to.before(depth) !== $from.before(depth)) return false;
      if (node.type === type) return liftListItem(list_item)(state, dispatch);
      dispatch?.(state.tr.setNodeMarkup($from.before(depth), type));
      return true;
    }
    return wrapInList(type)(state, dispatch);
  };
}
const commands = {
  ...textCommands, bulletList: listCommand(bullet_list), orderedList: listCommand(ordered_list),
  taskList: ((state, dispatch) => {
    const { $from } = state.selection;
    if ($from.depth >= 2 && $from.node($from.depth - 1).type === task_item) return liftListItem(task_item)(state, dispatch);
    return wrapInList(task_list)(state, dispatch);
  }) as Command,
};
const slashItems: [EditorCommand, string][] = [
  ['paragraph', 'Paragraph'], ['heading1', 'Heading 1'], ['heading2', 'Heading 2'], ['heading3', 'Heading 3'],
  ['bulletList', 'Bulleted list'], ['orderedList', 'Numbered list'], ['taskList', 'Checklist'],
  ['blockquote', 'Quote'], ['callout', 'Callout'], ['codeBlock', 'Code block'],
  ['table', 'Table'], ['toggle', 'Collapsible section'], ['columns2', 'Two columns'], ['columns3', 'Three columns'],
];
function blockPosition(doc: PMNode, index: number): number {
  let offset = 0;
  for (let i = 0; i < index; i++) offset += doc.child(i).nodeSize;
  return offset;
}
function activeBlock(state: EditorState): number { return Math.min(state.doc.childCount - 1, state.selection.$from.index(0)); }
function canonicalNode(node: PMNode): DocumentNode {
  if (node.type === hard_break) return { type: 'hard_break' }; // Formatting directly on a line break is invisible.
  if (node.isText) return { type: 'text', text: node.text!, ...(node.marks.length ? { marks: node.marks.map(m => m.type === link ? { type: 'link', attrs: { href: m.attrs.href } } : { type: m.type.name }) } : {}) };
  const value: DocumentNode = { type: node.type.name };
  if (node.type === heading || node.type === ordered_list || node.type === visual || node.type === code_block || node.type === task_item || node.type === toggle) value.attrs = { ...node.attrs };
  if (node.childCount) { value.content = []; node.forEach(child => value.content!.push(canonicalNode(child))); }
  return value;
}

/** Creates one editor and returns explicit lifecycle and authoring methods. */
export function createBlockEditor(mount: HTMLElement, options: EditorOptions = {}) {
  const dom = mount.ownerDocument;
  const hasUI = (name: 'slashMenu' | 'selectionToolbar' | 'blockHandle' | 'visualControls') => options.ui !== false && options.ui?.[name] !== false;
  const hasGrip = hasUI('blockHandle');
  const registry: Registry = Object.freeze(Object.assign(Object.create(null), options.registry));
  const choices: [EditorCommand, string][] = [...slashItems, ...Object.entries(registry).map(([key, spec]): [EditorCommand, string] => [`visual:${key}`, spec.label])];
  const decode = (value: unknown) => schema.nodeFromJSON(validateDocument(value, registry).doc);
  const initial = decode(options.document ?? emptyDocument());
  const shell = dom.createElement('div');
  shell.className = 'ble-shell';
  shell.toggleAttribute('data-has-grip', hasGrip);
  const grip = dom.createElement('button');
  grip.type = 'button';
  grip.className = 'ble-grip';
  grip.textContent = '⠿';
  grip.title = 'Click for block actions. Drag, or use Alt+Shift+↑ / ↓ to move.';
  grip.setAttribute('aria-label', 'Block reorder handle');
  grip.setAttribute('aria-keyshortcuts', 'Alt+Shift+ArrowUp Alt+Shift+ArrowDown');
  const guide = dom.createElement('div');
  guide.className = 'ble-guide';
  guide.setAttribute('aria-hidden', 'true');
  const menu = dom.createElement('div');
  menu.className = 'ble-menu';
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', 'Insert block');
  menu.hidden = true;
  const menuAnnouncement = dom.createElement('span');
  menuAnnouncement.className = 'ble-visually-hidden';
  menuAnnouncement.setAttribute('aria-live', 'polite');
  menuAnnouncement.setAttribute('aria-atomic', 'true');
  const controls = dom.createElement('div');
  controls.className = 'ble-menu ble-tools';
  controls.hidden = true;
  controls.setAttribute('role', 'group');
  const inlineTools = dom.createElement('div');
  inlineTools.className = 'ble-menu ble-inline-tools';
  inlineTools.setAttribute('role', 'toolbar');
  inlineTools.setAttribute('aria-label', 'Selection tools');
  inlineTools.hidden = true;
  const feedback = dom.createElement('span');
  feedback.className = 'ble-visually-hidden';
  feedback.setAttribute('aria-live', 'polite');
  grip.setAttribute('aria-haspopup', 'true');
  grip.setAttribute('aria-expanded', 'false');
  if (hasGrip) shell.append(grip, guide);
  shell.append(menu, menuAnnouncement, inlineTools, controls, feedback);
  mount.append(shell);

  let view: EditorView;
  const slashFloat = floatingSurface(menu);
  const selectionFloat = floatingSurface(inlineTools);
  const panelFloat = floatingSurface(controls);
  const caretAnchor = () => view.coordsAtPos(view.state.selection.from);
  // Created on first use because the view owns the anchor's DOM context.
  let slashAnchor: ReturnType<typeof virtualAnchor> | undefined;
  let selectionAnchor: ReturnType<typeof virtualAnchor> | undefined;
  let gripIndex = 0;
  type ReorderPreview = ReturnType<typeof createReorderPreview>;
  let dragging: { index: number; doc: PMNode; id: number; x: number; y: number; preview?: ReorderPreview } | undefined;
  let settling: ReorderPreview | undefined;
  let slash: { from: number; query: string } | undefined;
  let menuItems: [EditorCommand, string][] = [];
  let itemIndex = 0;
  let lastSlashKey = '';
  let dismissed = '';
  const serialize = (node: PMNode) => {
    const doc = canonicalNode(node);
    return validateDocument({ version: documentVersion(doc), doc }, registry);
  };
  const getDocument = () => serialize(view.state.doc);
  function emitDocument(source: DocumentChange['source']) {
    const snapshot = view.state.doc;
    options.onDocumentChange?.({ source, getDocument: () => serialize(snapshot) });
    options.onStateChange?.();
    options.onChange?.(serialize(snapshot));
  }
  function getSelectionState(): EditorSelectionState {
    const { state } = view;
    const { from, to, $from, empty } = state.selection;
    const marks = [strong, em, code, link].filter(mark => empty
      ? !!mark.isInSet(state.storedMarks ?? $from.marks()) : state.doc.rangeHasMark(from, to, mark));
    return { from, to, activeBlock: activeBlock(state), marks: marks.map(mark => mark.name),
      canUndo: undoDepth(state) > 0, canRedo: redoDepth(state) > 0 };
  }
  const focus = () => view.focus();

  function topDOM(index: number): HTMLElement | undefined {
    const node = view.nodeDOM(blockPosition(view.state.doc, index));
    return node?.nodeType === 1 ? node as HTMLElement : undefined;
  }
  function alignGrip(index: number) {
    if (!hasGrip) return;
    if (index < 0 || index >= view.state.doc.childCount) return;
    const node = topDOM(index);
    if (!node) return;
    gripIndex = index;
    grip.style.top = `${node.getBoundingClientRect().top - shell.getBoundingClientRect().top}px`;
  }
  function move(from: number, to: number) {
    const { state } = view;
    if (from === to || Math.min(from, to) < 0 || Math.max(from, to) >= state.doc.childCount) return false;
    const low = Math.min(from, to), high = Math.max(from, to);
    const start = blockPosition(state.doc, low);
    const end = blockPosition(state.doc, high + 1);
    const fromPos = blockPosition(state.doc, from);
    const nodes: PMNode[] = [];
    for (let i = low; i <= high; i++) nodes.push(state.doc.child(i));
    const [node] = nodes.splice(from - low, 1);
    nodes.splice(to - low, 0, node);
    const tr = closeHistory(state.tr.replaceWith(start, end, Fragment.fromArray(nodes)));
    const newPos = blockPosition(tr.doc, to);
    const { selection } = state;
    const inside = selection.from >= fromPos && selection.to <= fromPos + node.nodeSize;
    if (inside && selection instanceof TextSelection) {
      tr.setSelection(TextSelection.create(tr.doc, newPos + selection.anchor - fromPos, newPos + selection.head - fromPos));
    } else if (node.type === visual || (inside && selection instanceof NodeSelection)) {
      tr.setSelection(NodeSelection.create(tr.doc, newPos));
    } else {
      tr.setSelection(Selection.findFrom(tr.doc.resolve(newPos), 1) ?? Selection.near(tr.doc.resolve(newPos)));
    }
    view.dispatch(tr.scrollIntoView());
    // Keep the structural edit independent of typing on either side.
    view.dispatch(closeHistory(view.state.tr));
    return true;
  }
  const moveBlock = (direction: -1 | 1) => {
    if (direction !== -1 && direction !== 1) return false;
    const from = activeBlock(view.state);
    return move(from, from + direction);
  };

  /** Make one explicitly separate undo step for structural and host edits. */
  function commit(tr: Transaction) {
    view.dispatch(closeHistory(tr).scrollIntoView());
    view.dispatch(closeHistory(view.state.tr));
  }
  function selectAt(tr: Transaction, index: number) {
    const pos = blockPosition(tr.doc, Math.min(index, tr.doc.childCount - 1));
    const $pos = tr.doc.resolve(pos);
    tr.setSelection(Selection.findFrom($pos, 1) ?? Selection.near($pos));
    return tr;
  }
  function jumpToBlock(index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= view.state.doc.childCount) return false;
    view.dispatch(selectAt(view.state.tr, index).scrollIntoView());
    focus();
    return true;
  }
  function getOutline() {
    const result: { index: number; level: number; text: string }[] = [];
    view.state.doc.forEach((node, _pos, index) => {
      if (node.type === heading) result.push({ index, level: node.attrs.level, text: node.textContent });
    });
    return result;
  }
  function captureBlocks() {
    const { doc, selection } = view.state;
    const first = activeBlock(view.state);
    const last = selection.empty ? first : Math.min(doc.childCount - 1, Math.max(first, doc.resolve(selection.to - 1).index(0)));
    const blocks: DocumentNode[] = [];
    for (let i = first; i <= last; i++) blocks.push(canonicalNode(doc.child(i)));
    const envelope = { type: 'doc', content: blocks };
    return validateDocument({ version: documentVersion(envelope), doc: envelope }, registry).doc.content!;
  }
  function insertAt(index: number, input: unknown) {
    const doc = decode({ version: 3, doc: { type: 'doc', content: input } });
    const pos = blockPosition(view.state.doc, index);
    commit(selectAt(view.state.tr.insert(pos, doc.content), index));
    focus();
    return true;
  }
  const insertBlocks = (input: unknown) => insertAt(activeBlock(view.state) + 1, input);
  function captureSelection(): SelectionContext | undefined {
    const { selection, doc } = view.state;
    if (!(selection instanceof TextSelection) || selection.empty) return undefined;
    const { from, to, $from, $to } = selection;
    const endIndex = Math.min(doc.childCount, doc.resolve(to - 1).index(0) + 1);
    return {
      text: doc.textBetween(from, to, '\n', '\n'),
      replaceText(text) {
        // Deliberately narrow: a host must use a checked block insertion for multiline replacement.
        if (view.isDestroyed || view.state.doc !== doc || !$from.sameParent($to) || typeof text !== 'string' || !text || /[\r\n]/.test(text)) return false;
        const tr = view.state.tr.replaceWith(from, to, schema.text(text));
        commit(tr.setSelection(TextSelection.create(tr.doc, from + text.length)));
        focus();
        return true;
      },
      insertBlocksBelow(blocks) {
        if (view.isDestroyed || view.state.doc !== doc) return false;
        return insertAt(endIndex, blocks);
      },
    };
  }
  function removeBlock(index: number) {
    const { state } = view;
    const pos = blockPosition(state.doc, index);
    const end = pos + state.doc.child(index).nodeSize;
    const tr = state.doc.childCount === 1 ? state.tr.replaceWith(pos, end, paragraph.create()) : state.tr.delete(pos, end);
    commit(selectAt(tr, index));
  }
  function duplicateBlock(index: number) {
    const { state } = view;
    const pos = blockPosition(state.doc, index + 1);
    commit(selectAt(state.tr.insert(pos, state.doc.child(index)), index + 1));
  }
  function convertBlock(index: number, name: EditorCommand) {
    const { state } = view;
    const node = state.doc.child(index);
    const pos = blockPosition(state.doc, index);
    const caps = { paragraph, heading1: heading, heading2: heading, heading3: heading, blockquote, callout, codeBlock: code_block };
    const next = caps[name as keyof typeof caps];
    if (!next || !node.isTextblock || !next.validContent(node.content)) return false;
    const attrs = next === heading ? { level: Number(name.at(-1)) } : null;
    commit(selectAt(state.tr.setNodeMarkup(pos, next, attrs), index));
    return true;
  }

  function insertTopBlock(state: EditorState, block: PMNode, enter: boolean) {
    const i = activeBlock(state);
    const pos = blockPosition(state.doc, i);
    const prev = state.doc.child(i);
    const replace = prev.type === paragraph && !prev.content.size;
    const at = replace ? pos : pos + prev.nodeSize;
    const tr = state.tr.replaceWith(at, replace ? pos + prev.nodeSize : at, block);
    const after = at + block.nodeSize;
    if (after === tr.doc.content.size || (!enter && !tr.doc.resolve(after).nodeAfter?.isTextblock)) tr.insert(after, paragraph.create());
    return tr.setSelection(enter ? Selection.near(tr.doc.resolve(at + 1), 1) : TextSelection.create(tr.doc, after + 1));
  }
  function insertVisual(kind: string): Command {
    return (state, dispatch) => {
      const spec = getVisualSpec(registry, kind);
      if (!spec) return false;
      const props = validateVisualProps(spec, spec.defaults);
      dispatch?.(insertTopBlock(state, visual.create({ kind, props }), false).scrollIntoView());
      return true;
    };
  }
  const newCell = (header = false) => (header ? table_header : table_cell).create(null, paragraph.create());
  const newRow = (width: number, header = false) => table_row.create(null, Array.from({ length: width }, () => newCell(header)));
  function insertStructure(name: 'table' | 'toggle' | 'columns2' | 'columns3'): Command {
    return (state, dispatch) => {
      const block = name === 'table' ? table.create(null, [newRow(2, true), newRow(2)]) : name === 'toggle'
        ? toggle.create(null, [toggle_summary.create(), toggle_body.create(null, paragraph.create())])
        : columns.create(null, Array.from({ length: name === 'columns2' ? 2 : 3 }, () => column.create(null, paragraph.create())));
      dispatch?.(insertTopBlock(state, block, true).scrollIntoView());
      return true;
    };
  }
  function resizeTable(index: number, axis: 'row' | 'column', delta: -1 | 1) {
    const { state } = view;
    const node = state.doc.child(index);
    if (node.type !== table) return;
    const rows: PMNode[] = [];
    if (axis === 'row') {
      node.forEach(row => rows.push(row));
      if (delta === 1 && rows.length < 100) rows.push(newRow(node.firstChild!.childCount));
      if (delta === -1 && rows.length > 1) rows.pop();
    } else {
      const width = node.firstChild!.childCount;
      if (width + delta < 1 || width + delta > 20) return;
      node.forEach((row, _offset, i) => {
        const cells: PMNode[] = [];
        row.forEach(cell => cells.push(cell));
        if (delta === 1) cells.push(newCell(i === 0)); else cells.pop();
        rows.push(row.copy(Fragment.fromArray(cells)));
      });
    }
    const pos = blockPosition(state.doc, index);
    commit(selectAt(state.tr.replaceWith(pos, pos + node.nodeSize, table.create(null, rows)), index));
  }
  function action(name: EditorCommand): Command | undefined {
    if (name.startsWith('visual:')) return insertVisual(name.slice(7));
    if (name === 'table' || name === 'toggle' || name === 'columns2' || name === 'columns3') return insertStructure(name);
    return Object.hasOwn(commands, name) ? commands[name as keyof typeof commands] : undefined;
  }
  const command = (name: EditorCommand) => {
    const result = action(name)?.(view.state, view.dispatch, view) ?? false;
    focus();
    return result;
  };

  let panel: { kind: 'block' | 'inspect' | 'link'; index?: number; trigger?: HTMLElement; lifetime?: AbortController; holds?: number } | undefined;
  function announce(message: string) { feedback.textContent = message; }
  function tool(label: string, run: () => void, preserve = false) {
    const button = dom.createElement('button');
    button.type = 'button'; button.className = 'ble-action'; button.textContent = label;
    if (preserve) button.addEventListener('mousedown', e => e.preventDefault());
    button.addEventListener('click', run);
    return button;
  }
  function closePanel() {
    const previous = panel;
    panel = undefined;
    previous?.trigger?.setAttribute('aria-expanded', 'false');
    previous?.lifetime?.abort();
    panelFloat.close();
    controls.replaceChildren();
    grip.setAttribute('aria-expanded', 'false');
  }
  function showPanel(kind: 'block' | 'inspect' | 'link', label: string, index?: number) {
    closePanel();
    panel = { kind, index };
    controls.setAttribute('aria-label', label);
    controls.setAttribute('role', kind === 'inspect' ? 'dialog' : 'group');
    controls.classList.toggle('ble-inspector', kind === 'inspect');
    selectionFloat.close();
    if (kind === 'block') grip.setAttribute('aria-expanded', 'true');
  }
  function inspectBlock(index = activeBlock(view.state)): boolean {
    if (!Number.isInteger(index) || index < 0 || index >= view.state.doc.childCount) return false;
    const target = topDOM(index);
    return target ? inspectAt(blockPosition(view.state.doc, index), target) : false;
  }
  function inspectAt(pos: number, target: HTMLElement, trigger?: HTMLElement): boolean {
    const node = view.state.doc.nodeAt(pos);
    if (node?.type !== visual) return false;
    const spec = getVisualSpec(registry, node.attrs.kind);
    if (!spec?.inspect) return false;
    if (trigger && panel?.kind === 'inspect' && panel.trigger === trigger) { closePanel(); return true; }
    const source = view.state.doc;
    const title = spec.inspectTitle ?? `Edit ${String(node.attrs.kind)} settings`;
    showPanel('inspect', title);
    const lifetime = new AbortController();
    const activePanel = panel!;
    Object.assign(activePanel, { trigger, lifetime, holds: 0 });
    trigger?.setAttribute('aria-expanded', 'true');
    const restoreFocus = () => {
      const next = trigger?.isConnected ? trigger : target.querySelector<HTMLElement>('[data-ble-inspector-trigger]');
      if (next) next.focus({ preventScroll: true }); else focus();
    };
    const finish = () => { if (!lifetime.signal.aborted) { closePanel(); restoreFocus(); } };
    const form = spec.inspect(validateVisualProps(spec, node.attrs.props), {
      dom, signal: lifetime.signal, close: finish,
      holdOpen() {
        if (lifetime.signal.aborted) return () => {};
        activePanel.holds = (activePanel.holds ?? 0) + 1;
        let held = true;
        return () => { if (held) { held = false; activePanel.holds!--; } };
      },
      apply(input) {
        if (lifetime.signal.aborted || view.isDestroyed || view.state.doc !== source) throw new Error('This settings panel is no longer current. Reopen it and try again.');
        const props = validateVisualProps(spec, input);
        const tr = view.state.tr.setNodeMarkup(pos, visual, { kind: node.attrs.kind, props });
        closePanel();
        commit(tr.setSelection(NodeSelection.create(tr.doc, pos)));
        restoreFocus();
        announce('Block settings applied.');
      },
    });
    const header = dom.createElement('header'); header.className = 'ble-inspector-header';
    const heading = dom.createElement('h2'); heading.textContent = title;
    const close = tool('×', finish); close.classList.add('ble-inspector-dismiss'); close.setAttribute('aria-label', 'Close settings');
    header.append(heading, close);
    const body = dom.createElement('div'); body.className = 'ble-inspector-body'; body.append(form);
    controls.append(header, body);
    panelFloat.show(trigger ?? virtualAnchor(target, () => {
      const { top, left, right } = target.getBoundingClientRect();
      return { top, bottom: top + 18, left, right };
    }), 'bottom-start');
    const initialFocus = body.querySelector<HTMLElement>('input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex="0"]');
    (initialFocus ?? close).focus({ preventScroll: true });
    return true;
  }
  function openBlockTools(index: number) {
    if (panel?.kind === 'block' && panel.index === index) { closePanel(); return; }
    showPanel('block', 'Block actions', index);
    const node = view.state.doc.child(index);
    const add = (label: string, run: () => void, disabled = false) => {
      const button = tool(label, () => { closePanel(); run(); if (!panel) focus(); });
      button.disabled = disabled;
      controls.append(button);
    };
    add('Duplicate block', () => duplicateBlock(index));
    add('Delete block', () => removeBlock(index));
    add('Move this block up', () => { move(index, index - 1); }, index === 0);
    add('Move this block down', () => { move(index, index + 1); }, index === view.state.doc.childCount - 1);
    if (node.type === table) {
      add('Add table row', () => resizeTable(index, 'row', 1), node.childCount >= 100);
      add('Remove last table row', () => resizeTable(index, 'row', -1), node.childCount < 2);
      add('Add table column', () => resizeTable(index, 'column', 1), node.firstChild!.childCount >= 20);
      add('Remove last table column', () => resizeTable(index, 'column', -1), node.firstChild!.childCount < 2);
    }
    if (node.type === visual && getVisualSpec(registry, node.attrs.kind)?.inspect) add('Edit block settings', () => { const target = topDOM(index); if (target) inspectAt(blockPosition(view.state.doc, index), target, grip); });
    if (node.isTextblock) {
      const group = dom.createElement('div');
      group.className = 'ble-convert'; group.textContent = 'Convert to';
      controls.append(group);
      const kinds: [EditorCommand, string, typeof paragraph][] = [
        ['paragraph', 'Paragraph', paragraph], ['heading1', 'Heading 1', heading], ['heading2', 'Heading 2', heading],
        ['heading3', 'Heading 3', heading], ['blockquote', 'Quote', blockquote], ['callout', 'Callout', callout], ['codeBlock', 'Code block', code_block],
      ];
      for (const [name, label, type] of kinds) add(label, () => { convertBlock(index, name); }, !type.validContent(node.content));
    }
    panelFloat.show(grip, 'right-start');
    controls.querySelector('button')?.focus({ preventScroll: true });
  }
  function linkRange() {
    const { selection, doc } = view.state;
    if (!(selection instanceof TextSelection) || !selection.$from.sameParent(selection.$to) || !selection.$from.parent.type.allowsMarkType(link)) return;
    const { from, to, $from } = selection;
    if (!selection.empty) {
      let href: string | undefined;
      doc.nodesBetween(from, to, node => { if (node.isText && !href) href = link.isInSet(node.marks)?.attrs.href; });
      return { from, to, href };
    }
    const parent = $from.parent;
    const after = parent.childAfter($from.parentOffset);
    const before = parent.childBefore($from.parentOffset);
    const candidate = after.node && link.isInSet(after.node.marks) ? after : before;
    const mark = candidate.node && link.isInSet(candidate.node.marks);
    if (!mark) return;
    let start = candidate.offset, end = candidate.offset + candidate.node!.nodeSize;
    for (let i = candidate.index - 1; i >= 0 && mark.isInSet(parent.child(i).marks); i--) start -= parent.child(i).nodeSize;
    for (let i = candidate.index + 1; i < parent.childCount && mark.isInSet(parent.child(i).marks); i++) end += parent.child(i).nodeSize;
    return { from: $from.start() + start, to: $from.start() + end, href: mark.attrs.href as string };
  }
  function changeLink(range: { from: number; to: number }, href: string | null) {
    const mark = href === null ? null : link.create({ href: validateLinkHref(href) });
    const tr = view.state.tr.removeMark(range.from, range.to, link);
    if (mark) tr.addMark(range.from, range.to, mark);
    if (tr.docChanged) commit(tr);
    focus();
    return true;
  }
  function setLink(href: string | null) {
    const range = linkRange();
    return range ? changeLink(range, href) : false;
  }
  function openLinkEditor(): boolean {
    const range = linkRange();
    if (!range) return false;
    const source = view.state.doc;
    showPanel('link', 'Edit link');
    const form = dom.createElement('form'); form.className = 'ble-link-form';
    const label = dom.createElement('label');
    label.textContent = 'Link URL';
    const input = dom.createElement('input');
    input.type = 'text'; input.inputMode = 'url'; input.spellcheck = false;
    input.placeholder = 'https://example.com'; input.value = range.href ?? '';
    label.append(input);
    const error = dom.createElement('p'); error.className = 'ble-control-error'; error.setAttribute('role', 'alert');
    const apply = tool('Apply link', () => {}); apply.type = 'submit';
    function submit(href: string | null) {
      if (view.state.doc !== source) { error.textContent = 'The document changed. Reopen the link editor.'; return; }
      try { if (href !== null) validateLinkHref(href); }
      catch (e) { error.textContent = e instanceof Error ? e.message : String(e); return; }
      closePanel();
      changeLink(range!, href);
    }
    form.addEventListener('submit', e => { e.preventDefault(); submit(input.value.trim()); });
    form.append(label, apply);
    if (range.href) form.append(tool('Remove link', () => submit(null)));
    form.append(tool('Cancel link', () => { closePanel(); focus(); }), error);
    controls.append(form);
    panelFloat.show(virtualAnchor(view.dom, () => view.coordsAtPos(range.from)), 'bottom-start');
    input.focus({ preventScroll: true });
    return true;
  }
  inlineTools.append(
    tool('Bold selection', () => { command('bold'); }, true),
    tool('Italic selection', () => { command('italic'); }, true),
    tool('Code selection', () => { command('code'); }, true),
    tool('Edit selection link', () => { openLinkEditor(); }, true),
  );
  for (const extension of options.selectionActions ?? []) {
    inlineTools.append(tool(extension.label, () => {
      const context = captureSelection();
      if (!context) return;
      Promise.resolve().then(() => extension.run(context)).catch(() => announce('The host action did not complete.'));
    }, true));
  }
  function refreshInlineTools() {
    const { selection } = view.state;
    if (!hasUI('selectionToolbar') || panel || !(selection instanceof TextSelection) || selection.empty || selection.$from.parent.type === code_block ||
        (!view.hasFocus() && !inlineTools.contains(dom.activeElement))) {
      selectionFloat.close();
      return;
    }
    const linkButton = inlineTools.children[3] as HTMLButtonElement;
    linkButton.disabled = !linkRange();
    selectionAnchor ??= virtualAnchor(view.dom, () => {
      const start = caretAnchor();
      const end = view.coordsAtPos(view.state.selection.to, -1);
      // Anchor to the first line on multiline selections rather than hiding the whole range under the toolbar.
      return start.top === end.top ? { ...start, left: Math.min(start.left, end.left), right: Math.max(start.right, end.right) } : start;
    });
    selectionFloat.show(selectionAnchor, 'top-start');
  }
  function outside(event: PointerEvent) {
    if (panel && !panel.holds && event.target instanceof dom.defaultView!.Node && !controls.contains(event.target) && !grip.contains(event.target) && !panel.trigger?.contains(event.target)) closePanel();
  }
  dom.addEventListener('pointerdown', outside);
  function refreshOnFocus() {
    queueMicrotask(() => {
      if (view.isDestroyed) return;
      if (!view.composing) refreshMenu();
      refreshInlineTools();
    });
  }
  shell.addEventListener('focusout', refreshOnFocus);
  shell.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (dragging) {
      stopDrag(true);
      focus();
      announce('Block move canceled.');
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!panel) return;
    const trigger = panel.kind === 'block' ? grip : panel.trigger;
    closePanel();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true }); else focus();
    event.preventDefault();
  });

  function menuSelect(name: EditorCommand) {
    const fn = action(name);
    if (!slash || !fn) return;
    const { state } = view;
    const tr = state.tr.delete(slash.from, state.selection.from);
    const interim = state.apply(tr);
    const executed = fn(interim, extra => {
      for (const step of extra.steps) tr.step(step);
      tr.setSelection(Selection.fromJSON(tr.doc, extra.selection.toJSON()));
      if (extra.storedMarksSet) tr.setStoredMarks(extra.storedMarks);
    });
    if (executed) view.dispatch(tr.scrollIntoView());
    focus();
  }
  function refreshMenu() {
    if (!hasUI('slashMenu') || panel || (!view.hasFocus() && !menu.contains(dom.activeElement))) {
      slash = undefined; slashFloat.close(); return;
    }
    const { selection } = view.state;
    const { $from } = selection;
    const left = selection.empty && $from.depth === 1 && $from.parent.type === paragraph
      ? $from.parent.textBetween(0, $from.parentOffset, '\n', '\n') : '';
    const match = /^\/([a-z0-9 -]{0,32})$/i.exec(left);
    if (!match) { slash = undefined; slashFloat.close(); menuAnnouncement.textContent = ''; lastSlashKey = dismissed = ''; return; }
    const key = `${$from.start()}:${left}`;
    if (key === dismissed) { slash = undefined; slashFloat.close(); return; }
    const changed = key !== lastSlashKey;
    lastSlashKey = key;
    slash = { from: $from.start(), query: match[1].toLowerCase() };
    if (changed) {
      itemIndex = 0;
      menuItems = choices.filter(([name, label]) => `${label} ${name}`.toLowerCase().includes(slash!.query));
      menu.replaceChildren();
      if (!menuItems.length) {
        const message = dom.createElement('div'); message.className = 'ble-menu-empty'; message.textContent = 'No matching blocks'; menu.append(message);
      }
      menuItems.forEach(([name, label]) => {
        const button = dom.createElement('button');
        button.type = 'button'; button.className = 'ble-action'; button.textContent = label;
        button.addEventListener('mousedown', e => e.preventDefault());
        button.addEventListener('click', () => menuSelect(name));
        menu.append(button);
      });
    }
    paintMenu();
    slashAnchor ??= virtualAnchor(view.dom, caretAnchor);
    slashFloat.show(slashAnchor, 'bottom-start');
  }
  function paintMenu() {
    Array.from(menu.children).forEach((el, index) => el.classList.toggle('ble-current', index === itemIndex && menuItems.length > 0));
    const next = menuItems.length ? `${menuItems[itemIndex][1]}, ${itemIndex + 1} of ${menuItems.length}` : 'No matching blocks';
    if (menuAnnouncement.textContent !== next) menuAnnouncement.textContent = next;
  }
  function dropSlot(event: PointerEvent, preview: ReorderPreview) {
    const frame = view.dom.getBoundingClientRect();
    if (event.clientX < frame.left || event.clientX > frame.right || event.clientY < frame.top || event.clientY > frame.bottom) return undefined;
    return preview.slotAt(event.clientY);
  }
  function stopDrag(animateBack = false) {
    const old = dragging;
    if (!old) return;
    dragging = undefined;
    shell.removeAttribute('data-dragging');
    guide.removeAttribute('data-active');
    if (old.preview) {
      if (animateBack) { settling = old.preview; settling.settle(); }
      else old.preview.clear();
    }
    if (grip.hasPointerCapture(old.id)) grip.releasePointerCapture(old.id);
  }
  function settlingClear() { settling?.clear(); settling = undefined; }
  function cancelForResize() { stopDrag(); settlingClear(); }
  dom.defaultView?.addEventListener('resize', cancelForResize);
  grip.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    settlingClear();
    grip.focus({ preventScroll: true });
    dragging = { index: gripIndex, doc: view.state.doc, id: event.pointerId, x: event.clientX, y: event.clientY };
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener('pointermove', event => {
    if (dragging?.id !== event.pointerId || dragging.doc !== view.state.doc) return;
    if (!dragging.preview) {
      if (Math.hypot(event.clientX - dragging.x, event.clientY - dragging.y) < 5) return;
      closePanel();
      const elements: HTMLElement[] = [];
      view.state.doc.forEach((_node, pos) => {
        const element = view.nodeDOM(pos);
        if (element?.nodeType === 1) elements.push(element as HTMLElement);
      });
      if (elements.length !== view.state.doc.childCount) { stopDrag(); return; }
      shell.setAttribute('data-dragging', '');
      dragging.preview = createReorderPreview(shell, elements, grip, dragging.index, dragging.y);
    }
    const slot = dropSlot(event, dragging.preview);
    dragging.preview.update(event.clientY, slot);
    if (slot && slot.index !== dragging.index && slot.index !== dragging.index + 1) {
      guide.style.top = `${slot.y}px`;
      guide.setAttribute('data-active', '');
    } else guide.removeAttribute('data-active');
  });
  grip.addEventListener('pointerup', event => {
    if (dragging?.id !== event.pointerId) return;
    const { index: from, preview, doc } = dragging;
    const slot = preview && doc === view.state.doc ? dropSlot(event, preview) : undefined;
    const to = slot && slot.index - (slot.index > from ? 1 : 0);
    const moved = to !== undefined && to !== from;
    stopDrag(!moved);
    if (moved) {
      move(from, to);
      focus();
    } else if (!preview && doc === view.state.doc) openBlockTools(from);
    else focus();
  });
  grip.addEventListener('click', event => { if (event.detail === 0) openBlockTools(gripIndex); });
  grip.addEventListener('lostpointercapture', () => stopDrag(true));
  grip.addEventListener('pointercancel', () => stopDrag(true));
  grip.addEventListener('keydown', event => {
    if (dragging || !event.altKey || !event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    move(gripIndex, gripIndex + (event.key === 'ArrowUp' ? -1 : 1));
    alignGrip(activeBlock(view.state));
  });
  const shortcuts = inputRules({ rules: [
    textblockTypeInputRule(/^(#{1,3}) $/, heading, match => ({ level: match[1].length })),
    wrappingInputRule(/^([-+*]) $/, bullet_list),
    wrappingInputRule(/^(\d{1,9})\. $/, ordered_list, match => ({ order: Number(match[1]) }), (match, node) => node.attrs.order + node.childCount === Number(match[1])),
    textblockTypeInputRule(/^> $/, blockquote),
    textblockTypeInputRule(/^```([A-Za-z0-9_+-]{0,32}) $/, code_block, match => ({ language: match[1] || null })),
  ] });
  const unquoteAtStart: Command = (state, dispatch, editorView) => {
    let pos = state.selection instanceof TextSelection && state.selection.empty ? state.selection.from : undefined;
    if (editorView?.hasFocus()) {
      const root = editorView.root as Document | (ShadowRoot & { getSelection?: () => globalThis.Selection | null });
      const native = typeof root.getSelection === 'function' ? root.getSelection() : editorView.dom.ownerDocument.getSelection();
      if (native?.anchorNode && editorView.dom.contains(native.anchorNode)) {
        if (!native.isCollapsed) return false;
        // DOM selection can be a frame ahead of editor state after an ArrowLeft.
        pos = editorView.posAtDOM(native.anchorNode, native.anchorOffset);
      }
    }
    if (pos === undefined || pos < 0 || pos > state.doc.content.size) return false;
    const $pos = state.doc.resolve(pos);
    if ($pos.parentOffset !== 0 || $pos.parent.type !== blockquote) return false;
    if (dispatch) {
      const tr = state.tr.setNodeMarkup($pos.before(), paragraph);
      commit(tr.setSelection(TextSelection.create(tr.doc, pos)));
    }
    return true;
  };
  function stepCell(direction: number): Command {
    return (state, dispatch) => {
      const { $from } = state.selection;
      if ($from.depth < 4 || $from.node(1).type !== table) return false;
      const positions: number[] = [];
      const tablePos = $from.before(1);
      $from.node(1).forEach((row, rowOffset) => row.forEach((_cell, cellOffset) => positions.push(tablePos + 4 + rowOffset + cellOffset)));
      const at = positions.indexOf($from.start(4));
      const next = positions[at + direction];
      if (at < 0 || next === undefined) return false;
      dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, next)).scrollIntoView());
      return true;
    };
  }
  // Prevent cross-structure selection edits from leaving a ragged table. Ordinary typing
  // doesn't need JSON normalization; only top-level table shape is checked here.
  const tableShape = new Plugin({ filterTransaction(tr) {
    if (!tr.docChanged) return true;
    let valid = true;
    tr.doc.forEach(node => {
      if (node.type !== table) return;
      const width = node.firstChild!.childCount;
      if (width > 20 || node.childCount > 100) valid = false;
      node.forEach((row, _o, i) => {
        if (row.childCount !== width) valid = false;
        row.forEach(cell => { if (cell.type !== (i ? table_cell : table_header)) valid = false; });
      });
    });
    return valid;
  } });
  const plugins = [tableShape, history(), shortcuts, keymap({
    'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo,
    'Mod-k': () => hasUI('selectionToolbar') && openLinkEditor(),
    'Alt-F10': () => { if (inlineTools.hidden) return false; inlineTools.querySelector('button')?.focus(); return true; },
    'Mod-b': commands.bold, 'Mod-i': commands.italic, 'Mod-`': commands.code,
    'Alt-Shift-ArrowUp': () => { moveBlock(-1); return true; }, 'Alt-Shift-ArrowDown': () => { moveBlock(1); return true; },
    Backspace: undoInputRule,
    Enter: (state, dispatch) => {
      const { selection } = state;
      const { $from } = selection;
      if (selection.empty && $from.depth === 1 && $from.parent.type === paragraph && $from.parentOffset === $from.parent.content.size) {
        const fence = /^```([A-Za-z0-9_+-]{0,32})$/.exec($from.parent.textContent);
        if (fence) {
          dispatch?.(closeHistory(state.tr.delete($from.start(), $from.end()).setNodeMarkup($from.before(), code_block, { language: fence[1] || null })).scrollIntoView());
          return true;
        }
      }
      if (selection.empty && $from.parent.type === toggle_summary) {
        const pos = $from.before(1);
        if (dispatch) {
          const tr = state.tr;
          if (!$from.node(1).attrs.open) tr.setNodeMarkup(pos, toggle, { open: true });
          const bodyPos = $from.after(2) + 1;
          dispatch(tr.setSelection(Selection.near(tr.doc.resolve(bodyPos), 1)).scrollIntoView());
        }
        return true;
      }
      return splitListItem(task_item, { checked: false })(state, dispatch) || splitListItem(list_item)(state, dispatch);
    },
    'Mod-Enter': (state, dispatch) => {
      const { $from } = state.selection;
      if (!$from.depth) return false;
      const top = $from.node(1);
      if ($from.parent.type !== code_block && top.type !== table && top.type !== columns && top.type !== toggle) return false;
      const after = $from.after(1);
      if (dispatch) {
        const tr = state.tr;
        if (top.type === code_block || state.doc.nodeAt(after)?.type !== paragraph) tr.insert(after, paragraph.create());
        dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
      }
      return true;
    },
    Tab: (state, dispatch) => stepCell(1)(state, dispatch) || sinkListItem(list_item)(state, dispatch),
    'Shift-Tab': (state, dispatch) => stepCell(-1)(state, dispatch) || liftListItem(list_item)(state, dispatch),
    'Shift-Enter': (state, dispatch) => {
      if (!state.selection.$from.parent.isTextblock) return false;
      if (state.selection.$from.parent.type === code_block) { dispatch?.(state.tr.insertText('\n').scrollIntoView()); return true; }
      dispatch?.(state.tr.replaceSelectionWith(hard_break.create(), false).scrollIntoView());
      return true;
    },
  }), keymap(baseKeymap)];
  const newState = (doc: PMNode) => EditorState.create({ doc, plugins });
  function synchronize(tr?: Transaction, previous?: EditorState) {
    if (tr?.docChanged && (panel?.kind === 'block' || panel?.kind === 'inspect')) closePanel();
    const doc = view.state.doc;
    if (options.placeholder) view.dom.toggleAttribute('data-empty', doc.childCount === 1 && doc.firstChild?.type === paragraph && !doc.firstChild.content.size);
    alignGrip(activeBlock(view.state));
    if (!view.composing) refreshMenu();
    refreshInlineTools();
    if (tr?.docChanged) emitDocument('edit');
    if (previous && (tr?.docChanged || !view.state.selection.eq(previous.selection) || view.state.storedMarks !== previous.storedMarks || !tr)) options.onSelectionChange?.(getSelectionState());
  }
  view = new EditorView(shell, {
    state: newState(initial),
    attributes: { class: 'ble-editor', role: 'textbox', 'aria-label': options.label ?? 'Document editor', 'aria-multiline': 'true', spellcheck: 'true', ...(options.placeholder ? { 'aria-placeholder': options.placeholder, 'data-placeholder': options.placeholder } : {}) },
    dispatchTransaction(tr) {
      const previous = view.state;
      const next = previous.apply(tr);
      if (next === previous) return; // A structure invariant rejected the transaction.
      if (tr.docChanged) { stopDrag(); settlingClear(); }
      view.updateState(next);
      synchronize(tr, previous);
    },
    nodeViews: {
      toggle(node, _view, getPos) {
        const root = dom.createElement('div'); root.className = 'ble-toggle';
        const button = dom.createElement('button'); button.type = 'button'; button.className = 'ble-toggle-button'; button.contentEditable = 'false';
        const contentDOM = dom.createElement('div');
        root.append(button, contentDOM);
        const sync = (current: PMNode) => {
          const open = current.attrs.open === true;
          root.dataset.open = String(open);
          button.textContent = open ? '▾' : '▸';
          button.setAttribute('aria-expanded', String(open));
          button.setAttribute('aria-label', open ? 'Collapse section' : 'Expand section');
        };
        sync(node);
        button.addEventListener('click', () => {
          const pos = getPos();
          if (pos === undefined) return;
          const current = view.state.doc.nodeAt(pos);
          if (current?.type !== toggle) return;
          const open = !current.attrs.open;
          const tr = view.state.tr.setNodeMarkup(pos, toggle, { open });
          if (!open && tr.selection.from >= pos + 1 + current.firstChild!.nodeSize && tr.selection.from < pos + current.nodeSize) {
            tr.setSelection(TextSelection.create(tr.doc, pos + 1 + current.firstChild!.nodeSize - 1));
          }
          commit(tr);
        });
        return { dom: root, contentDOM,
          update(next) { if (next.type !== toggle) return false; sync(next); return true; },
          stopEvent: event => event.target === button,
          ignoreMutation: mutation => mutation.type !== 'selection' && !contentDOM.contains(mutation.target),
        };
      },
      task_item(node, _view, getPos) {
        const row = dom.createElement('li');
        const input = dom.createElement('input'); input.type = 'checkbox'; input.contentEditable = 'false';
        const contentDOM = dom.createElement('div');
        row.append(input, contentDOM);
        const sync = (n: PMNode) => { input.checked = n.attrs.checked; input.setAttribute('aria-label', n.attrs.checked ? 'Mark task incomplete' : 'Mark task complete'); };
        sync(node);
        input.addEventListener('change', () => {
          const pos = getPos();
          if (pos === undefined) return;
          const current = view.state.doc.nodeAt(pos);
          if (current?.type !== task_item) return;
          commit(view.state.tr.setNodeMarkup(pos, task_item, { checked: input.checked }));
        });
        return {
          dom: row, contentDOM,
          update(next) { if (next.type !== task_item) return false; sync(next); return true; },
          stopEvent: event => event.target === input,
          ignoreMutation: mutation => mutation.target === input,
        };
      },
      visual(node, _view, getPos) {
        const wrapper = dom.createElement('div');
        wrapper.className = 'ble-visual';
        wrapper.contentEditable = 'false';
        let currentNode = node;
        let lifetime: AbortController | undefined;
        const draw = (n: PMNode) => {
          lifetime?.abort();
          lifetime = new AbortController();
          const { signal } = lifetime;
          const spec = getVisualSpec(registry, n.attrs.kind)!;
          const props = validateVisualProps(spec, n.attrs.props);
          const hadFocus = wrapper.contains(dom.activeElement);
          const content = spec.render(props, dom, { mode: 'editor', signal });
          wrapper.replaceChildren(content);
          if (hasUI('visualControls') && spec.quickEdit) {
            const quick = dom.createElement('div'); quick.className = 'ble-visual-quick';
            quick.append(spec.quickEdit(props, { dom, signal, apply(input) {
              const pos = getPos();
              if (signal.aborted || pos === undefined || view.isDestroyed || view.state.doc.nodeAt(pos) !== currentNode || !currentNode.sameMarkup(n)) throw new Error('This block changed. Try again.');
              const next = validateVisualProps(spec, input);
              commit(view.state.tr.setNodeMarkup(pos, visual, { kind: n.attrs.kind, props: next }));
            } }));
            if (spec.inspect) {
              const edit = tool(spec.editLabel ?? 'Edit block settings', () => {
                const pos = getPos();
                if (pos !== undefined) inspectAt(pos, wrapper, edit);
              });
              edit.setAttribute('data-ble-inspector-trigger', '');
              edit.setAttribute('aria-haspopup', 'dialog'); edit.setAttribute('aria-expanded', 'false');
              quick.append(edit);
            }
            wrapper.prepend(quick);
            if (hadFocus) quick.querySelector<HTMLElement>('select, input, button')?.focus({ preventScroll: true });
          }
        };
        draw(node);
        const interactive = (event: Event) => (event.target as Element | null)?.closest?.('button,input,textarea,select,label,video,audio,a[href],[data-ble-interactive]');
        wrapper.addEventListener('dblclick', event => {
          if (!hasUI('visualControls') || interactive(event)) return;
          const pos = getPos();
          if (pos !== undefined) inspectAt(pos, wrapper);
        });
        return { dom: wrapper, update(next) {
          if (next.type !== visual || next.attrs.kind !== currentNode.attrs.kind) return false;
          const changed = !next.sameMarkup(currentNode);
          currentNode = next;
          if (changed) draw(next);
          return true;
        }, stopEvent: event => {
          const control = interactive(event);
          // Leave safe bookmark links inert while editing, just like inline links.
          if (event.type === 'click' && control?.matches('a[href]')) event.preventDefault();
          return Boolean(control);
        }, ignoreMutation: () => true, destroy() { lifetime?.abort(); } };
      },
    },
    handleKeyDown(_view, event) {
      if (!slash || event.isComposing || view.composing || event.altKey || event.metaKey || event.ctrlKey) return false;
      if (event.key === 'Escape') { dismissed = lastSlashKey; slash = undefined; slashFloat.close(); menuAnnouncement.textContent = ''; return true; }
      if (!menuItems.length) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        itemIndex = (itemIndex + delta + menuItems.length) % menuItems.length;
        paintMenu();
        const item = menu.children[itemIndex] as HTMLElement | undefined;
        if (item && item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
        if (item && item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
          menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
        }
        return true;
      }
      if (event.key === 'Enter' && !event.shiftKey) { menuSelect(menuItems[itemIndex][0]); return true; }
      return false;
    },
    handleDOMEvents: {
      keydown(editorView, event) {
        if (event.isComposing || editorView.composing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
            (event.key !== 'Backspace' && event.key !== 'Delete')) return false;
        if (!unquoteAtStart(editorView.state, editorView.dispatch, editorView)) return false;
        event.preventDefault();
        return true;
      },
      beforeinput(editorView, event) {
        // Virtual keyboards may send a deletion without a useful keydown.
        if (!event.cancelable || event.isComposing || editorView.composing ||
            (event.inputType !== 'deleteContentBackward' && event.inputType !== 'deleteContentForward')) return false;
        if (!unquoteAtStart(editorView.state, editorView.dispatch, editorView)) return false;
        event.preventDefault();
        return true;
      },
      focus() { refreshOnFocus(); return false; },
      click(_view, event) {
        if (event.target instanceof dom.defaultView!.Element && event.target.closest('a[href]')) { event.preventDefault(); return true; }
        return false;
      },
      mousemove(_view, event) {
        if (dragging) return false;
        let el = event.target as Node | null;
        while (el?.parentNode && el.parentNode !== view.dom) el = el.parentNode;
        if (el?.parentNode === view.dom) alignGrip(view.state.doc.resolve(view.posAtDOM(view.dom, Array.prototype.indexOf.call(view.dom.childNodes, el))).index(0));
        return false;
      },
      paste(_view, event) {
        event.preventDefault();
        const { state } = view;
        if (options.formattedPaste !== false && event.clipboardData && state.selection.$from.parent.type !== code_block) {
          const slice = readClipboardHTML(event.clipboardData.getData('text/html'), dom);
          if (slice) {
            const tr = state.tr.replaceSelection(slice).setMeta('paste', true).setMeta('uiEvent', 'paste');
            if (tr.docChanged) { commit(tr); return true; }
          }
        }
        const text = event.clipboardData?.getData('text/plain');
        if (!text) return true;
        const parts = text.replace(/\r\n?/g, '\n').split('\n');
        if (parts.length === 1 || state.selection.$from.parent.type === code_block) view.dispatch(state.tr.insertText(parts.join('\n')).scrollIntoView());
        else {
          const content = Fragment.fromArray(parts.map(line => paragraph.create(null, line ? schema.text(line) : null)));
          view.dispatch(state.tr.replaceSelection(new Slice(content, 1, 1)).scrollIntoView());
        }
        return true;
      },
      drop(_view, event) {
        event.preventDefault(); // No default HTML/URL/file insertion, including cross-editor drops.
        return true;
      },
    },
  });
  synchronize();
  return {
    getDocument,
    setDocument(input: unknown) {
      const doc = decode(input); // Validate completely before replacing the live document.
      stopDrag(); settlingClear();
      closePanel();
      const previous = view.state;
      view.updateState(newState(doc));
      synchronize(undefined, previous);
      emitDocument('load');
    },
    focus, command, moveBlock, getSelectionState, getOutline, jumpToBlock, captureBlocks, insertBlocks, captureSelection, setLink, inspectBlock,
    undo() { const result = undo(view.state, view.dispatch); focus(); return result; },
    redo() { const result = redo(view.state, view.dispatch); focus(); return result; },
    destroy() {
      dom.removeEventListener('pointerdown', outside);
      dom.defaultView?.removeEventListener('resize', cancelForResize);
      stopDrag(); settlingClear();
      slashFloat.close(); selectionFloat.close(); closePanel();
      view.destroy(); shell.remove();
    },
  };
}
