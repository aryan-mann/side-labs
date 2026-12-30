import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { parseDocument } from '../dist/document.js';

let browser;
before(async () => { browser = await chromium.launch({ chromiumSandbox: true }); });
after(async () => browser?.close());
const asset = name => readFile(new URL(`../dist/browser/${name}`,import.meta.url),'utf8');
const sample = await readFile(new URL('../examples/Brainhome.artifact.tsx',import.meta.url),'utf8');
const runnerHeaders = JSON.parse(await asset('headers.json'));
const strict = { 'Content-Security-Policy': "default-src 'none'; frame-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'none'" };

async function launch(t, source, options = {}) {
  const page = await browser.newPage({ viewport: {width: 1460, height: 900}, ...options });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const name = url.pathname.slice(1);
    if (url.origin !== 'https://design.invalid' || url.search || !/^(?:editor\.mjs|editor\.css|parent\.mjs|runner\.html|runner\.mjs|runtime\.mjs|compiler\.js)?$/.test(name)) {
      errors.push(name); return route.abort();
    }
    if (!name) return route.fulfill({contentType:'text/html',headers:strict,
      body:'<!doctype html><link rel="stylesheet" href="/editor.css"><style>body{margin:0}main{height:100vh}</style><main></main>'});
    return route.fulfill({body:await asset(name),contentType:name.endsWith('html')?'text/html':name.endsWith('css')?'text/css':'text/javascript',
      headers:name==='runner.html'?runnerHeaders:{'X-Content-Type-Options':'nosniff'}});
  });
  await page.goto('https://design.invalid/');
  await page.evaluate(async source => {
    const { mountEditor } = await import('/editor.mjs');
    const root = document.querySelector('main');
    window.props = {source,onChange(source){ props.source = source; app.update(props); },onPick(pick){window.picked=pick;}};
    window.openStudy = () => { window.app?.dispose(); window.app = mountEditor(root, props); };
    openStudy();
  }, source);
  return page;
}
const button = (page, name) => page.getByRole('button',{ name, exact:true });
const content = (page,n=0) => page.locator('.sld-board').nth(n).frameLocator('iframe').frameLocator('iframe');

test('multi-board source: shared props, local values, real Picks, page switching and reopening', async t => {
  const page = await launch(t, sample);
  const header = content(page);
  await header.getByText('Notes',{exact:true}).waitFor();
  await content(page,3).getByText('Reading group').waitFor();
  await button(page,'Options').click();
  await page.getByLabel('Product',{exact:true}).fill('Side Labs');
  await content(page,1).getByText('SIDE LABS / NOTES').waitFor();
  await page.getByLabel('Title',{exact:true}).fill('Inbox');
  await header.getByText('Inbox').waitFor();
  await button(page,'Pick an element').click();
  const rect = await header.locator('h1').boundingBox();
  await page.mouse.click(rect.x + rect.width/2, rect.y + rect.height/2);
  await page.getByLabel('Comment',{exact:true}).fill('Try a smaller headline');
  await button(page,'Add pick').click();
  const pick = await page.evaluate(() => window.picked);
  assert.equal(pick.text,'Inbox'); assert.equal(pick.component,'Header');assert.equal(pick.comment,'Try a smaller headline');
  await button(page,'Close comment').click();
  await page.getByLabel('Page',{exact:true}).selectOption({label:'Header variants'});
  await content(page,1).getByText('Notes',{exact:true}).waitFor();
  await content(page,1).getByText('SIDE LABS / NOTES').waitFor();
  const saved = await page.evaluate(() => props.source);
  const m = parseDocument(saved);
  assert.equal(m.values.product, 'Side Labs');
  assert.equal(m.pages[0].boards[0].options.title,'Inbox');
  assert.equal(m.pages[1].boards[1].options.style,'Compact');
  await page.evaluate(() => openStudy());
  await content(page).getByText('Inbox').waitFor();
});

test('ordinary option changes preserve running state; save/reopen resets state but not options', async t => {
  const page = await launch(t, `import {useOptions} from '@artifacts/options'; import {useState} from 'react';
    export default function Counter(){ const { label }=useOptions({label:'Visits'}); const [n,set]=useState(0);
    return <button onClick={()=>set(n+1)}>{label}: {n}</button> }`);
  const preview = content(page);
  await button(preview,'Visits: 0').click();
  await button(preview,'Visits: 1').waitFor();
  await page.getByLabel('Label',{exact:true}).fill('Clicks');
  await button(preview,'Clicks: 1').waitFor();
  await page.evaluate(() => openStudy());
  await button(content(page),'Clicks: 0').waitFor();
});

test('geometry and titles persist in the same TSX without shifting sibling boards', async t => {
  const page = await launch(t, sample);
  const title = page.getByLabel('Title',{exact:true});
  await title.fill('Library');
  await title.press('Tab');
  const width = page.getByLabel('Width',{exact:true});
  await width.fill('560');
  await width.press('Enter');
  const board = page.locator('.sld-board').first();
  const rect = await board.boundingBox();
  await page.mouse.move(rect.x+60, rect.y+80);
  await page.mouse.down();
  await page.mouse.move(rect.x+95, rect.y+105,{steps:5});
  await page.mouse.up();
  const saved = await page.evaluate(() => props.source);
  const [first,neighbor] = parseDocument(saved).pages[0].boards;
  assert.equal(first.title,'Library');
  assert.equal(first.width,560);
  assert.ok(first.x > 0 && first.y > 0);
  assert.deepEqual(neighbor,parseDocument(sample).pages[0].boards[1]);
  await page.evaluate(() => openStudy());
  await content(page).getByRole('heading',{name:'Notes'}).waitFor();
  assert.equal(await width.inputValue(),'560');
});

test('saving a discussion is separate from a Pick; failed saves keep drafts and stale locations are not pinned', async t => {
  const page = await launch(t, sample);
  await page.evaluate(() => {
    let fail = true;
    props.discussions = [];
    props.onDiscussionChange = async ({ type, anchor }) => {
      if (fail) { fail = false; throw new Error('Save the design first.'); }
      if (type !== 'create') throw new Error('Unexpected edit');
      props.discussions = [{ id: 'review', anchor, outdated: false, resolved: false,
        messages: [{ author: 'user', body: anchor.comment, createdAt: Date.now() }] }];
      app.update(props);
    };
    app.update(props);
  });
  const heading = content(page).getByRole('heading',{name:'Notes'});
  await heading.waitFor();
  await button(page,'Pick an element').click();
  const box = await heading.boundingBox();
  await page.mouse.click(box.x + box.width/2, box.y + box.height/2);
  const comment = page.getByLabel('Comment',{exact:true});
  assert.equal(await button(page,'Add pick').count(), 0);
  assert.equal(await page.locator('.sld-heading strong').innerText(), 'h1');
  await comment.fill('Try a smaller heading');
  await button(page,'Save comment').click();
  await page.getByText('Save the design first.').waitFor();
  assert.equal(await comment.inputValue(), 'Try a smaller heading');
  await button(page,'Save comment').click();
  await button(page,'Open comment 1').waitFor();
  assert.equal(await page.evaluate(() => window.picked), undefined);
  assert.equal(await page.evaluate(() => props.source), sample);
  await page.evaluate(() => openStudy());
  await button(page,'Open comment 1').click();
  await page.getByText('Try a smaller heading',{exact:true}).waitFor();
  await page.evaluate(() => {
    props.discussions = props.discussions.map(d => ({ ...d, outdated: true }));
    app.update(props);
  });
  await page.getByText(/Outdated/).first().waitFor();
  assert.equal(await button(page,'Open comment 1').count(),0);
});

test('Interact enables every board in place; comment labels use the declared target', async t => {
  const page = await launch(t, sample);
  const newNote = button(content(page), '+ New note');
  const pin = button(content(page, 3), 'Pin note');
  await newNote.waitFor();
  await pin.waitFor();
  for (const name of ['Code', 'Play', 'Comments']) assert.equal(await button(page, name).count(), 0);
  const board = page.locator('.sld-board').first();
  const before = await board.boundingBox();
  await button(page, 'Interact').click();
  await newNote.click();
  await pin.click();
  await button(content(page, 3), 'Pinned').waitFor();
  await content(page).getByText('33', { exact: true }).waitFor();
  await button(page, 'Select').click();
  assert.deepEqual(await board.boundingBox(), before);
  await button(page, 'Pick an element').click();
  const box = await newNote.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  assert.equal(await page.locator('.sld-heading strong').innerText(), 'New note');
  await button(page, 'Add pick').click();
  const pick = await page.evaluate(() => window.picked);
  assert.equal(pick.designId, 'new-note');
  assert.equal(pick.designTitle, 'New note');
  await button(content(page, 3), 'Pinned').waitFor();
});

test('phone gestures navigate without editing or dropping pins; threads open on demand', async t => {
  const page = await launch(t, sample, { hasTouch: true, viewport: { width: 390, height: 720 } });
  await page.evaluate(() => {
    props.discussions = [];
    props.onDiscussionChange = async ({ anchor }) => {
      props.discussions.push({ id: 'review', anchor, outdated: false, resolved: false,
        messages: [{ author: 'user', body: anchor.comment, createdAt: Date.now() }] });
      app.update(props);
    };
    app.update(props);
  });
  const tool = name => button(page, name);
  const tap = name => tool(name).tap();
  const heading = content(page).getByRole('heading', { name: 'Notes' });
  await heading.waitFor();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type,
    touchPoints: points.map(([x, y], id) => ({ id, x, y })) });
  const board = page.locator('.sld-board').first();
  const box = () => board.boundingBox();
  const fit = await box();
  const x = Math.round(fit.x + fit.width / 2), y = Math.round(fit.y + fit.height / 2);
  async function drag() {
    await touch('touchStart', [x,y]);
    await touch('touchMove', [x+22,y+32]);
    await touch('touchEnd');
  }
  for (const name of ['Zoom in','Zoom out','Actual size']) assert.equal(await tool(name).count(), 0);
  await drag();
  assert.ok(Math.abs((await box()).x - fit.x - 22) < 1);
  await tap('Fit all');
  await tap('Pick an element');
  await touch('touchStart', [x-18,y], [x+18,y]);
  await touch('touchMove', [x-36,y], [x+36,y]);
  await touch('touchEnd');
  await page.waitForFunction(w => document.querySelector('.sld-board').offsetWidth > w, fit.width * 1.9);
  await drag();
  assert.equal(await page.locator('.sld-comment').count(), 0);
  const h = await heading.boundingBox();
  await page.touchscreen.tap(h.x + h.width/2, h.y + h.height/2);
  await page.getByLabel('Comment',{exact:true}).fill('More space');
  await tap('Save comment');
  await tool('Open comment 1').waitFor();
  assert.equal(await page.locator('.sld-panel').count(), 0);
  assert.equal(await page.evaluate(() => props.discussions[0].anchor.tag), 'h1');
  await tap('Fit all');
  for (const width of [390, 320, 268, 228]) {
    await page.setViewportSize({ width, height: 720 });
    for (const name of ['Pan','Move boards','Interact','Pick an element','Fit all','Show comments','Inspector']) {
      const r = await tool(name).boundingBox();
      assert.ok(r.x >= 0 && r.x + r.width <= width && r.width >= 40 && r.height >= 40, `${width} ${name}: ${JSON.stringify(r)}`);
    }
    await tap('Show comments');
    await page.locator('.sld-threads').waitFor();
    await page.touchscreen.tap(width/2, 90);
    await page.locator('.sld-panel').waitFor({ state:'hidden' });
  }
  await tap('Open comment 1');
  await page.locator('.sld-messages').waitFor();
  await page.touchscreen.tap(130, 90);
  assert.equal(await page.evaluate(() => props.source), sample);
  await page.setViewportSize({width:390,height:720});
  await tap('Move boards');
  await tap('Fit all');
  await drag();
  await page.waitForFunction(source => props.source !== source, sample);
  assert.notEqual(parseDocument(await page.evaluate(() => props.source)).pages[0].boards[0].x,
    parseDocument(sample).pages[0].boards[0].x);
});
