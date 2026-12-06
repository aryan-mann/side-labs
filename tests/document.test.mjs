import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentVersion, emptyDocument, validateDocument } from '@side-labs/block-editor/document';
import { createMediaRegistry, mediaRegistry } from '@side-labs/block-editor/media';
import { exportMarkdown, importMarkdown } from '@side-labs/block-editor/interchange';

const registry = { notice: { mdxName: 'Notice', label: 'Notice', defaults: { version: 1, title: 'A', values: [10, 20] }, validate(props) {
  if (props?.version !== 1 || typeof props?.title !== 'string' || !Array.isArray(props.values) || !props.values.every(Number.isFinite)) throw new Error('Bad notice');
  return props;
}, render() { throw new Error('Import/export must never invoke render'); } } };
const model = (...content) => ({ version: 1, doc: { type: 'doc', content } });
const visual = (kind, props) => ({ type: 'visual', attrs: { kind, props } });
const mdx = { mode: 'mdx', registry };
const expectFailure = result => { assert.equal(result.ok, false); assert.equal(result.diagnostics[0].severity, 'error'); };

test('validates, canonicalizes and independently copies a JSON document', () => {
  const value = model({ type: 'paragraph', content: [
    { type: 'text', text: 'one ', marks: [{ type: 'em' }, { type: 'strong' }] },
    { type: 'text', text: 'two', marks: [{ type: 'strong' }, { type: 'em' }] },
  ] }, visual('notice', registry.notice.defaults));
  const checked = validateDocument(JSON.parse(JSON.stringify(value)), registry);
  assert.equal(checked.doc.content[0].content[0].text, 'one two');
  checked.doc.content[1].attrs.props.values[0] = 42;
  assert.equal(registry.notice.defaults.values[0], 10);
  assert.throws(() => validateDocument(model(visual('notice', { ...registry.notice.defaults, version: 2 })), registry));
});

test('rejects unknown versions and nodes, malformed structures, marks and visual props', () => {
  for (const value of [null, { ...emptyDocument(), version: 4 }, model(), model({ type: 'iframe' }),
    model({ type: 'paragraph', attrs: { onclick: 'bad' } }), model({ type: 'heading', attrs: { level: 4 } }),
    model({ type: 'ordered_list', attrs: { order: '1' } }), model({ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'strong' }, { type: 'code' }] }] }),
    model(visual('toString', {})), model(visual('notice', { version: 1, title: 1, values: [] })),
    model(visual('notice', JSON.parse('{"version":1,"title":"a","values":[1],"__proto__":{"polluted":true}}'))),
  ]) assert.throws(() => validateDocument(value, registry));
  assert.equal(Object.prototype.polluted, undefined);
});

test('Markdown supported blocks, marks, ordered start, nested list and hard break round-trip semantically', () => {
  const source = '# Heading\n\nA **bold** *word* and `code`.\\\nNext line.\n\n4. first\n   - nested\n5. second\n';
  const imported = importMarkdown(source);
  assert.equal(imported.ok, true, JSON.stringify(imported));
  const exported = exportMarkdown(imported.value);
  assert.equal(exported.ok, true, JSON.stringify(exported));
  assert.deepEqual(importMarkdown(exported.value).value, imported.value);
  assert.equal(imported.value.doc.content[2].attrs.order, 4);
});

test('restricted MDX round-trips literal JSON data without executing contents', () => {
  const value = model(visual('notice', { version: 1, title: '<script>not code</script> {1+1} & 🧪', values: [10, 20.5] }));
  const exported = exportMarkdown(value, mdx);
  assert.equal(exported.ok, true, JSON.stringify(exported));
  assert.match(exported.value, /^<Notice data="%7B/);
  assert.deepEqual(importMarkdown(exported.value, mdx).value, value);
  expectFailure(exportMarkdown(value, { registry }));
});

test('unsupported Markdown/MDX is rejected atomically, with no JSX/expressions/HTML path', () => {
  for (const source of ['[link](javascript:alert%281%29)', '<script>text</script>', '![image](https://example.com/img.png)', '> quote\n>\n> second paragraph', '#### heading', '    indented code']) expectFailure(importMarkdown(`Keep this\n\n${source}`));
  for (const source of ['{globalThis.example = 1}', 'export const value = 1', 'import X from "./x"', '<Notice data={1} />', '<Notice {...props} />', '<Notice data="%7B%7D" key="x"/>',
    '<div />', '<Missing data="%7B%7D" />', '<Notice data="%7B%7D">child</Notice>', 'Inline <Notice data="%7B%7D" /> content', '<Notice data="%7B%7D" />',
    `<Notice data="${encodeURIComponent('{"version":1,"title":"x","values":[1],"title":"y"}')}" />`,
    `<Notice data="${encodeURIComponent('{"version":1,"title":"x","values":[9007199254740993]}')}" />`,
  ]) expectFailure(importMarkdown(`Keep this\n\n${source}`, mdx));
});

test('empty documents round-trip but extra empty blocks cannot be silently discarded', () => {
  assert.deepEqual(importMarkdown('').value, emptyDocument());
  assert.equal(exportMarkdown(emptyDocument()).value, '');
  expectFailure(exportMarkdown(model({ type: 'paragraph' }, { type: 'paragraph', content: [{ type: 'text', text: 'visible' }] })));
});

test('v2 adds checked links, quotes, checklists and plain fenced code, with v1 still readable', () => {
  const source = '[**See docs**](https://example.com/docs) and [`code`](https://example.com/code)\n\n> A quote\n\n- [x] Done\n- [ ] Next\n\n```js\nconst code = "<img src=x>";\n```\n';
  for (const mode of ['markdown', 'mdx']) {
    const opts = { mode };
    const imported = importMarkdown(source, opts);
    assert.equal(imported.ok, true, JSON.stringify(imported));
    assert.equal(imported.value.version, 2);
    assert.equal(imported.value.doc.content[2].content[0].attrs.checked, true);
    assert.equal(imported.value.doc.content[2].content[1].attrs.checked, false);
    assert.equal(imported.value.doc.content[3].attrs.language, 'js');
    const exported = exportMarkdown(imported.value, opts);
    assert.equal(exported.ok, true, JSON.stringify(exported));
    assert.deepEqual(importMarkdown(exported.value, opts).value, imported.value);
    assert.throws(() => validateDocument({ ...imported.value, version: 1 }));
  }
  assert.equal(validateDocument(emptyDocument()).version, 1);
});

test('v2 refuses unsafe URL forms, checklist flattening, indented code, and unsupported callout transfer', () => {
  for (const href of ['javascript:alert(1)', 'data:text/html,bad', '//example.com', 'https://user:pass@example.com', 'https://example.com/a b']) {
    assert.throws(() => validateDocument({ version: 2, doc: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href } }] }] },
    ] } }));
  }
  for (const source of ['- [x] checked\n- plain', '1. [x] checked', '- main\n  - [x] nested', '    code', '[text](https://example.com "not retained")']) expectFailure(importMarkdown(source));
  expectFailure(exportMarkdown({ version: 2, doc: { type: 'doc', content: [{ type: 'callout', content: [{ type: 'text', text: 'note' }] }] } }));
});

test('v3 preserves structures, rejects malformed shapes, and refuses lossy Markdown/MDX exports', () => {
  const p = { type: 'paragraph', content: [{ type: 'text', text: 'Kept' }] };
  const node = (type, ...content) => ({ type, content });
  const table = node('table', node('table_row', node('table_header', p)), node('table_row', node('table_cell', p)));
  const toggle = { ...node('toggle', node('toggle_summary', { type: 'text', text: 'Title' }), node('toggle_body', p)), attrs: { open: false } };
  const columns = node('columns', node('column', p), node('column', p));
  const doc = node('doc', table, toggle, columns);
  assert.equal(documentVersion(doc), 3);
  assert.equal(documentVersion(node('doc', p)), 2);
  assert.deepEqual(validateDocument({ version: 3, doc }), { version: 3, doc });
  assert.throws(() => validateDocument({ version: 2, doc }));
  for (const bad of [node('table', node('table_row', node('table_cell', p))),
    node('table', table.content[0], node('table_row', node('table_cell', p), node('table_cell', p))),
    node('columns', node('column', table), node('column', p)), node('columns', node('column', p)),
    { ...toggle, attrs: { open: 1 } }]) {
    assert.throws(() => validateDocument({ version: 3, doc: node('doc', bad) }));
  }
  for (const mode of ['markdown', 'mdx']) expectFailure(exportMarkdown({ version: 3, doc }, { mode }));
});

test('registered media stays literal and round-trips in restricted MDX with safe URL validation', () => {
  const item = { src: '/assets/example.png', alt: 'Alt', caption: '<b>Literal</b>' };
  const value = { ...model(visual('media', { layout: 'masonry', items: [item] }),
    visual('video', { src: 'https://example.test/example.webm', caption: 'Clip' }),
    visual('bookmark', { url: 'https://example.test/page', label: 'Label', description: 'Description' })), version: 2 };
  const options = { mode: 'mdx', registry: mediaRegistry };
  assert.deepEqual(validateDocument(value, mediaRegistry), value);
  expectFailure(exportMarkdown(value, { registry: mediaRegistry }));
  const out = exportMarkdown(value, options);
  assert.equal(out.ok, true);
  const imported = importMarkdown(out.value, options);
  assert.equal(imported.ok, true);
  assert.deepEqual(imported.value.doc, value.doc);
  for (const src of ['//tracker.test/image', 'javascript:alert(1)', 'data:image/svg+xml,a', 'http://example.test/a', '/%2e%2e/a', '/a/%2Fb', 'https://a:b@example.test/a']) {
    assert.throws(() => validateDocument(model(visual('media', { layout: 'gallery', items: [{ ...item, src }] })), mediaRegistry));
  }
  assert.throws(() => validateDocument(model(visual('media', { layout: 'external', items: [item] })), mediaRegistry));
});


test('reference-only registries accept durable IDs, never transient URLs or ambiguous source data', () => {
  const policy = createMediaRegistry({ allowURLSources: false });
  const item = { assetId: 'file-42', alt: 'Alt', caption: 'Caption' };
  const value = model(visual('media', { layout: 'gallery', items: [item] }), visual('video', {assetId:'clip-42'}));
  assert.deepEqual(validateDocument(value, policy), value);
  for (const registry of [policy, mediaRegistry]) {
    for (const entry of [{...item,src:'/assets/a.png'}, {assetId:'',alt:'',caption:''}, {src:'blob:https://example.test/mock',alt:'',caption:''}]) {
      assert.throws(() => validateDocument(model(visual('media', {layout:'gallery',items:[entry]})), registry));
    }
  }
  assert.throws(() => validateDocument(model(visual('video', {src:'/assets/clip.webm'})), policy));
  assert.doesNotThrow(() => validateDocument(model(visual('video', {src:''})), policy));
});
