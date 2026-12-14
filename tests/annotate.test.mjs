import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { isPdfAnchor, mountPdfViewer } from '@side-labs/annotate';
import { PdfViewer } from '@side-labs/annotate/react';
import { hitsInk, inkOutline, isPdfInk, splitInk } from '@side-labs/annotate/ink';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { openStore } from '../apps/annotate-demo/store.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Annotate ships only the viewer, types, CSS and package metadata', () => {
  const [archive] = JSON.parse(execFileSync('npm', [
    'pack', '--workspace', '@side-labs/annotate', '--dry-run', '--json', '--ignore-scripts',
    '--offline', '--cache', '.npm-cache',
  ], { cwd: new URL('../', import.meta.url), encoding: 'utf8' }));
  const files = new Set(archive.files.map(file => file.path));
  for (const name of ['index.js', 'index.d.ts', 'ink.js', 'ink.d.ts', 'react.js', 'react.d.ts', 'style.css', 'style.css.d.ts']) {
    assert.ok(files.has('dist/' + name), name);
  }
  for (const file of files) {
    assert.match(file, /^(?:README\.md|package\.json|dist\/(?:style\.css(?:\.d\.ts)?|[\w-]+\.(?:js|d\.ts)))$/);
  }
  assert.deepEqual(archive.bundled, []);
});

test('pressure affects pen thickness, markers stay flat, and crossed segments erase', () => {
  const stroke = { format:'pdf', version:1, documentId:'file', page:2, kind:'ink', brush:'pen',
    color:'#102040', size:3, points:[[0,20,.2,0],[100,20,.2,10]] };
  assert.ok(isPdfInk(stroke));
  for (const invalid of [{color:'red'}, {size:0}, {points:[[1,2,1.2,0]]}, {points:[]}]) {
    assert.equal(isPdfInk({...stroke,...invalid}),false);
  }
  const width = (brush, p) => {
    const ys = inkOutline({...stroke,brush,points:[[0,20,p,0],[100,20,p,10]]}).map(v=>v[1]);
    return Math.max(...ys)-Math.min(...ys);
  };
  assert.ok(width('pen',.8)>width('pen',.2));
  assert.equal(width('marker',.8),width('marker',.2));
  assert.ok(hitsInk(stroke,[50,0,0,0],[50,100,0,0],2));
  assert.equal(hitsInk(stroke,[50,25,0,0],[50,100,0,0],2),false);
});

test('SQLite host persists by version and rejects stale or mismatched writes', t => {
  const directory = mkdtempSync(join(tmpdir(), 'annotate-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'notes.sqlite');
  const store = openStore(file, 'doc1');
  const first = store.load();
  const anchor = { format: 'pdf', version: 1, documentId: 'doc1', kind: 'box', page: 1, rect: [1, 2, 3, 4] };
  const note = { id: 'n1', set: 'B', comment: 'hello', anchor };
  assert.equal(store.save({ ...first, notes: [note] }), 200);
  assert.equal(store.save(first), 409);
  store.close();
  const reopened = openStore(file, 'doc1');
  const state = reopened.load();
  assert.deepEqual(state, { ...first, notes: [note], revision: 1 });
  assert.equal(reopened.save({ ...state, notes: [note, note] }), 400);
  assert.equal(reopened.save({ ...state, notes: [{ ...note, anchor: { ...anchor, documentId: 'doc2' } }] }), 400);
  const thread = { ...note, comment: '', draft: 'Next thought', ask: false, messages: [
    { kind: 'comment', text: 'hello' }, { kind: 'question', text: 'Why?' }, { kind: 'mock', text: 'Test answer' },
  ] };
  for (const invalid of [{ messages: {} }, { messages: [null] }, { messages: [{ kind: 'comment', text: 4 }] },
    { messages: [{ kind: 'other', text: 'bad' }] }, { draft: [] }, { ask: 'true' }]) {
    assert.equal(reopened.save({ ...state, notes: [{ ...thread, ...invalid }] }), 400);
  }
  assert.equal(reopened.save({ ...state, notes: [thread] }), 200);
  assert.deepEqual(reopened.load().notes, [thread]);
  assert.equal(reopened.save({ ...reopened.load(), notes: [] }), 200);
  assert.deepEqual(reopened.load().notes, []);
  reopened.close();
  const other = openStore(file, 'doc2');
  assert.equal(other.save(state), 400);
  assert.equal(other.load().revision, 0);
  other.close();
});

test('annotate browser and React entry points can be imported without a DOM', () => {
  assert.equal(typeof mountPdfViewer, 'function');
  assert.equal(renderToString(createElement(PdfViewer, { documentId: 'file', source: 'file.pdf' })), '<div></div>');
});

test('PDF anchor JSON round trips and rejects unusable geometry and mismatched payloads', () => {
  const box = { format: 'pdf', documentId: 'file:1', page: 1, version: 1, kind: 'box', rect: [-2, 1, 30, 40] };
  const highlight = { ...box, kind: 'highlight', quote: 'Some text', rects: [box.rect] };
  for (const value of [box, highlight]) assert.ok(isPdfAnchor(JSON.parse(JSON.stringify(value))));
  for (const value of [null, {}, { ...box, format: 'other' }, { ...box, version: 2 }, { ...box, documentId: '' },
    { ...box, page: 0 }, { ...box, page: 1.5 }, { ...box, rect: [0, 0, Infinity, 1] },
    { ...box, rect: [2, 1, 1, 2] }, { ...highlight, quote: ' ' }, { ...highlight, rects: [] },
    { ...highlight, rects: [box.rect, [0, 0, 0, 1]] }]) assert.equal(isPdfAnchor(value), false);
});

test('partial eraser clips sparse segments, preserves samples and only removes covered dots', () => {
  const stroke = { brush: 'pen', size: 2, points: [[0,10,.2,0],[100,10,.8,100]] };
  const p = (x,y) => [x,y,.5,0];
  const parts = splitInk(stroke,p(50,-50),p(50,50),9);
  assert.equal(parts.length,2);
  assert.deepEqual(parts.map(s => s.points.map(([x,y,,t]) => [x,y,t])), [
    [[0,10,0],[40,10,40]], [[60,10,60],[100,10,100]],
  ]);
  assert.ok(Math.abs(parts[0].points[1][2] - .44) < 1e-6);
  assert.ok(Math.abs(parts[1].points[0][2] - .56) < 1e-6);
  assert.deepEqual(splitInk(stroke,p(50,10),p(50,10),9),parts);
  assert.equal(splitInk(stroke,p(40,20),p(80,20),9)[0],stroke);
  assert.deepEqual(splitInk(stroke,p(-5,10),p(110,10),9),[]);
  const dot = { ...stroke, points: [p(50,10)] };
  assert.deepEqual(splitInk(dot,p(10,10),p(80,10),1),[]);
  assert.equal(splitInk(dot,p(10,10),p(20,10),1)[0],dot);
  const loop = { ...stroke, points: [p(0,0),p(100,0),p(100,50),p(0,50),p(0,0)] };
  assert.equal(splitInk(loop,p(50,-5),p(50,55),4).length,3);
});
