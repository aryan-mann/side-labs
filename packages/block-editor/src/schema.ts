import { Schema } from 'prosemirror-model';
import { addListNodes } from 'prosemirror-schema-list';
import { validateLinkHref } from './document.js';

const base = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block ordinary', content: 'inline*', toDOM: () => ['p', 0], parseDOM: [{ tag: 'p' }] },
    heading: {
      group: 'block ordinary', content: 'inline*', defining: true, attrs: { level: { default: 1 } },
      toDOM: n => [`h${n.attrs.level}`, 0],
      parseDOM: [1, 2, 3].map(level => ({ tag: `h${level}`, attrs: { level } })),
    },
    blockquote: { group: 'block ordinary', content: 'inline*', defining: true, toDOM: () => ['blockquote', 0], parseDOM: [{ tag: 'blockquote' }] },
    callout: { group: 'block ordinary', content: 'inline*', defining: true, toDOM: () => ['aside', { class: 'ble-callout' }, 0] },
    code_block: {
      group: 'block ordinary', content: 'text*', marks: '', code: true, defining: true,
      attrs: { language: { default: null } },
      toDOM: n => ['pre', ['code', n.attrs.language ? { 'data-language': n.attrs.language } : {}, 0]],
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
    },
    task_list: { group: 'block ordinary', content: 'task_item+', toDOM: () => ['ul', { class: 'ble-tasks' }, 0] },
    task_item: { content: 'paragraph', defining: true, attrs: { checked: { default: false } }, toDOM: () => ['li', 0] },
    visual: {
      group: 'block ordinary', atom: true, selectable: true,
      attrs: { kind: {}, props: {} },
      toDOM: () => ['div', { class: 'ble-visual' }],
    },
    table: { group: 'block', content: 'table_row+', isolating: true,
      toDOM: () => ['div', { class: 'ble-table' }, ['table', ['tbody', 0]]] },
    table_row: { content: '(table_header | table_cell)+', toDOM: () => ['tr', 0] },
    table_header: { content: 'paragraph', isolating: true, toDOM: () => ['th', { scope: 'col' }, 0] },
    table_cell: { content: 'paragraph', isolating: true, toDOM: () => ['td', 0] },
    toggle: { group: 'block', content: 'toggle_summary toggle_body', isolating: true, attrs: { open: { default: true } },
      toDOM: n => ['div', { class: 'ble-toggle', 'data-open': String(n.attrs.open) }, 0] },
    toggle_summary: { content: 'inline*', defining: true, toDOM: () => ['div', { class: 'ble-toggle-summary' }, 0] },
    toggle_body: { content: 'ordinary+', isolating: true, toDOM: () => ['div', { class: 'ble-toggle-body' }, 0] },
    columns: { group: 'block', content: 'column column column?', isolating: true,
      toDOM: n => ['div', { class: 'ble-columns', 'data-count': String(n.childCount) }, 0] },
    column: { content: 'ordinary+', isolating: true, toDOM: () => ['div', { class: 'ble-column' }, 0] },
    text: { group: 'inline' },
    hard_break: { group: 'inline', inline: true, selectable: false, toDOM: () => ['br'], parseDOM: [{ tag: 'br' }] },
  },
  marks: {
    link: {
      attrs: { href: {} }, inclusive: false,
      toDOM: n => ['a', { href: n.attrs.href, rel: 'noopener noreferrer' }, 0],
      parseDOM: [{ tag: 'a[href]', getAttrs: node => {
        try { return { href: validateLinkHref((node as HTMLElement).getAttribute('href')) }; }
        catch { return false; }
      } }],
    },
    strong: { toDOM: () => ['strong', 0], parseDOM: [{ tag: 'strong' }, { tag: 'b' }] },
    em: { toDOM: () => ['em', 0], parseDOM: [{ tag: 'em' }, { tag: 'i' }] },
    code: { excludes: 'strong em', code: true, toDOM: () => ['code', 0], parseDOM: [{ tag: 'code' }] },
  },
});
export const schema: Schema = new Schema({
  nodes: addListNodes(base.spec.nodes, 'paragraph (paragraph | bullet_list | ordered_list)*', 'block ordinary'),
  marks: base.spec.marks,
});
