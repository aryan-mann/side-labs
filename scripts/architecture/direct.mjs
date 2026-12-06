// Matched editing substrate only: no slash/drag UI, persistence, validator or rendering.
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { baseKeymap, toggleMark } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { splitListItem, sinkListItem, liftListItem } from 'prosemirror-schema-list';
import { schema } from './baseline-schema.mjs';

export function mount(element, content) {
  return new EditorView(element, { state: EditorState.create({
    doc: schema.nodeFromJSON(content), plugins: [history(), keymap({
      'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-b': toggleMark(schema.marks.strong),
      'Mod-i': toggleMark(schema.marks.em), 'Mod-`': toggleMark(schema.marks.code),
      Enter: splitListItem(schema.nodes.list_item), Tab: sinkListItem(schema.nodes.list_item), 'Shift-Tab': liftListItem(schema.nodes.list_item),
    }), keymap(baseKeymap)],
  }) });
}
