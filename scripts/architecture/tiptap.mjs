// Tiptap Core + @tiptap/pm and local extensions, not StarterKit or UI wrappers.
import { Editor, Extension, Node, Mark } from '@tiptap/core';
import { history, undo, redo } from '@tiptap/pm/history';

const fixed = (name, tag, group, content, config = {}) => Node.create({
  name, group, content, parseHTML: () => [{ tag }], renderHTML: () => [tag, 0], ...config,
});
const inlineMark = (name, tag, key, config = {}) => Mark.create({
  name, parseHTML: () => [{ tag }], renderHTML: () => [tag, 0],
  addKeyboardShortcuts() { return { [key]: () => this.editor.commands.toggleMark(name) }; }, ...config,
});
const extensions = [
  Node.create({ name: 'doc', topNode: true, content: 'block+' }),
  fixed('paragraph', 'p', 'block', 'inline*'),
  Node.create({ name: 'text', group: 'inline' }),
  fixed('heading', 'h1', 'block', 'inline*', {
    defining: true, addAttributes: () => ({ level: { default: 1, rendered: false } }),
    parseHTML: () => [1, 2, 3].map(level => ({ tag: `h${level}`, getAttrs: () => ({ level }) })),
    renderHTML: ({ node }) => [`h${node.attrs.level}`, 0],
  }),
  fixed('hard_break', 'br', 'inline', undefined, { inline: true, selectable: false, renderHTML: () => ['br'] }),
  fixed('visual', 'div.ble-visual', 'block', undefined, {
    atom: true, addAttributes: () => ({ kind: { rendered: false }, props: { rendered: false } }),
    parseHTML: () => [], renderHTML: () => ['div', { class: 'ble-visual' }],
  }),
  fixed('bullet_list', 'ul', 'block', 'list_item+'),
  fixed('ordered_list', 'ol', 'block', 'list_item+', {
    addAttributes: () => ({ order: { default: 1, parseHTML: el => Number(el.getAttribute('start') ?? 1), renderHTML: a => a.order === 1 ? {} : { start: a.order } } }),
    renderHTML: ({ HTMLAttributes }) => ['ol', HTMLAttributes, 0],
  }),
  fixed('list_item', 'li', undefined, 'paragraph (paragraph | bullet_list | ordered_list)*', {
    defining: true, addKeyboardShortcuts() { return {
      Enter: () => this.editor.commands.splitListItem(this.name),
      Tab: () => this.editor.commands.sinkListItem(this.name),
      'Shift-Tab': () => this.editor.commands.liftListItem(this.name),
    }; },
  }),
  inlineMark('strong', 'strong', 'Mod-b'), inlineMark('em', 'em', 'Mod-i'), inlineMark('code', 'code', 'Mod-`', { code: true, excludes: '_' }),
  Extension.create({ name: 'history', addProseMirrorPlugins: () => [history()], addKeyboardShortcuts() { return {
    'Mod-z': () => undo(this.editor.state, this.editor.view.dispatch), 'Mod-Shift-z': () => redo(this.editor.state, this.editor.view.dispatch),
  }; } }),
];
export function mount(element, content) { return new Editor({ element, extensions, content, injectCSS: false }); }
