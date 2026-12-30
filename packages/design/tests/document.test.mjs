import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument, previewSource, saveDocument } from '../dist/document.js';

const code = `// preserve component comments
export function PageOne(){ return <h1>Welcome</h1> }
export const Phone = () => <div/>;`;
const source = `${code}
export const setup = {
  options: { accent: '#ff7722', role: ['Reader', 'Writer'] },
  pages: [
    { title: 'Study', boards: [PageOne, /* view */ {component: Phone, width: 390}, PageOne] },
    { title: 'Next', boards: [Phone] },
  ],
} as const;`;

test('discovers references, names, shared props and independent instances without evaluation', () => {
  const model = parseDocument(`throw new Error('never evaluate');\n${source}`);
  assert.equal(model.options.accent.type, 'color');
  assert.equal(model.options.role.value, 'Reader');
  assert.equal(model.pages[0].boards[0].title, 'Page One');
  assert.equal(model.pages[0].boards[1].width, 390);
  assert.equal(new Set(model.pages.flatMap(p => p.boards.map(b => b.id))).size, 4);
  assert.equal(previewSource(source), code);
  assert.equal(saveDocument(source, parseDocument(source)), source);
});

test('a move, resize and shared and local overrides survive saving without moving neighbors', () => {
  const model = parseDocument(source);
  Object.assign(model.pages[0].boards[0], { x: -77, width: 598, height: 1300, options: { size: 32 } });
  model.pages[0].boards[1].title = 'Phone: "A"';
  model.values = { role: 'Writer' };
  const saved = saveDocument(source, model);
  assert.equal(previewSource(saved), code);
  assert.ok(saved.includes('/* view */'));
  assert.ok(saved.includes("{ title: 'Next', boards: [Phone] }"));
  assert.deepEqual(parseDocument(saved), model);
  assert.equal(saveDocument(saved, model), saved);
  model.values = {};
  model.pages[0].boards[0].options = {};
  assert.deepEqual(parseDocument(saveDocument(saved, model)), model);
});

test('plain single component keeps single-view mode, including after setting changes', () => {
  const original = 'export default function A(){return <button>Test</button>} // last line';
  const model = parseDocument(original);
  assert.equal(model.explicit, false);
  model.pages[0].boards[0].options = { title: 'Hi!', visible: true };
  const saved = saveDocument(original, model);
  assert.equal(previewSource(saved), original);
  assert.deepEqual(parseDocument(saved), model);
});

test('board shorthand and repeated component customizations stay independent', () => {
  const s = `${code}\nexport const setup={boards:[PageOne, PageOne]}`;
  const m = parseDocument(s);
  m.pages[0].boards[1].options = { variant: 'Bright' };
  assert.deepEqual(parseDocument(saveDocument(s,m)),m);
});

test('rejects non-declarative or ambiguous setup and malformed source before writing', () => {
  for (const setup of ['{boards:[PageOne()] }', '{boards:[Unknown]}', '{boards:[]}',
    '{boards:[PageOne], options: getOptions()}', '{boards:[PageOne], options:{__proto__:2}}',
    '{boards:[{component:PageOne,id:"x"},{component:Phone,id:"x"}]}',
    '{boards:[{component:Phone,width:999999}]}','{pages:[],boards:[PageOne]}',
    '{boards:[PageOne],values:{undeclared:true}}','{boards:[PageOne], ...other}',
    '{boards:[PageOne]','{boards:[PageOne], boards:[Phone]}']) {
    assert.throws(() => parseDocument(`${code}\nexport const setup=${setup}`), undefined, setup);
  }
});

test('synthesizing single-view overrides refuses to shadow a setup binding', () => {
  for (const binding of ['const setup = 1;', 'import { useState as setup } from "react";',
    'const {setup} = {setup:2};', 'function setup() {}', 'const existing = 1; export {existing as setup};']) {
    const source = binding + '\nexport default function App(){return <div/>}';
    const model = parseDocument(source);
    model.pages[0].boards[0].options = { enabled: true };
    assert.throws(() => saveDocument(source,model), /setup binding/);
  }
});
