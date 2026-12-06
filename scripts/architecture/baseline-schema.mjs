// Frozen v0.1 repertoire so changes to the editor don't invalidate the matched comparison.
import { Schema } from 'prosemirror-model';
import { addListNodes } from 'prosemirror-schema-list';
const base = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0], parseDOM: [{ tag: 'p' }] },
    heading: { group: 'block', content: 'inline*', defining: true, attrs: { level: { default: 1 } },
      toDOM: n => [`h${n.attrs.level}`, 0], parseDOM: [1, 2, 3].map(level => ({ tag: `h${level}`, attrs: { level } })) },
    visual: { group: 'block', atom: true, selectable: true, attrs: { kind: {}, props: {} }, toDOM: () => ['div', { class: 'ble-visual' }] },
    text: { group: 'inline' },
    hard_break: { group: 'inline', inline: true, selectable: false, toDOM: () => ['br'], parseDOM: [{ tag: 'br' }] },
  },
  marks: {
    strong: { toDOM: () => ['strong', 0], parseDOM: [{ tag: 'strong' }, { tag: 'b' }] },
    em: { toDOM: () => ['em', 0], parseDOM: [{ tag: 'em' }, { tag: 'i' }] },
    code: { excludes: '_', code: true, toDOM: () => ['code', 0], parseDOM: [{ tag: 'code' }] },
  },
});
export const schema = new Schema({ nodes: addListNodes(base.spec.nodes, 'paragraph (paragraph | bullet_list | ordered_list)*', 'block'), marks: base.spec.marks });
