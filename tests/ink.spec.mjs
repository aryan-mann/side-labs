import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openStore } from '../apps/annotate-demo/store.mjs';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';

test.use({ viewport: { width: 1138, height: 768 }, hasTouch: true, isMobile: true });

const button = (page, name) => page.getByRole('button', { name, exact: true });
async function open(page) {
  await page.goto('/annotate/index.html');
  await button(page,'Try handwriting').click();
  await expect(page.locator('.sla-viewer')).toHaveAttribute('aria-busy','false');
}

async function pen(client, type, x, y, force = .5) {
  await client.send('Input.dispatchMouseEvent', {
    type, x, y, force, button:'left', buttons: type === 'mouseReleased' ? 0 : 1, pointerType:'pen',
  });
}

test('pen pressure and dots survive SQLite reload, page zoom, hiding, erasing and undo', async ({page}) => {
  const store = openStore(':memory:', 'practice');
  const pdf = await readFile('apps/annotate-demo/public/pen-practice.pdf');
  await page.route('**/annotate/index.html', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<head>', '<head><meta name="annotate-mode" content="sqlite">');
    await route.fulfill({ response, body });
  });
  await page.route('**/document.pdf', route => route.fulfill({ contentType:'application/pdf', body:pdf }));
  await page.route('**/api/notes', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: {name:'pen-practice.pdf', ...store.load()} });
    const status = store.save(route.request().postDataJSON());
    return route.fulfill({status, json:{revision:store.load().revision}});
  });
  await page.goto('/annotate/index.html');
  const sheet = page.locator('[data-page-number="1"]');
  await expect(sheet.locator('.sla-ink')).toHaveCount(1);
  const client = await page.context().newCDPSession(page);
  const strokes = sheet.locator('[data-ink-id]');
  await pen(client,'mousePressed',400,350,.15);
  await pen(client,'mouseMoved',450,365,.7);
  await pen(client,'mouseMoved',500,350,.92);
  await pen(client,'mouseReleased',500,350,0);
  await expect(strokes).toHaveCount(1);
  const first = await strokes.first().getAttribute('d');
  await pen(client,'mousePressed',550,360);
  await pen(client,'mouseReleased',550,360,0);
  await expect.poll(() => store.load().notes.length).toBe(2);
  const pts = store.load().notes[0].anchor.points;
  expect(pts[0][2]).toBeCloseTo(.15,2);
  expect(pts.at(-1)[2]).toBeCloseTo(.92,2);
  await page.reload();
  await expect(strokes).toHaveCount(2);
  await expect(strokes.first()).toHaveAttribute('d',first);
  await button(page,'Stroke eraser').click();
  await pen(client,'mousePressed',450,280);
  await pen(client,'mouseMoved',450,420);
  await pen(client,'mouseReleased',450,420,0);
  await expect(strokes).toHaveCount(1);
  await button(page,'Undo stroke').click();
  await expect(strokes).toHaveCount(2);
  await button(page,'Redo stroke').click();
  await expect(strokes).toHaveCount(1);
  await button(page,'Ink layers').click();
  await button(page,'Hide on this page').click();
  await expect(strokes).toHaveCount(0);
  await button(page,'Show on this page').click();
  await expect(strokes).toHaveCount(1);
  const atFit = await strokes.first().boundingBox();
  await page.getByLabel('Zoom').selectOption('1.5');
  await expect(sheet).toHaveCSS('width','1185px');
  await expect(strokes).toHaveCount(1);
  const zoomed = await strokes.first().boundingBox();
  expect(zoomed.width / atFit.width).toBeCloseTo(1.5,1);
  await expect.poll(() => store.load().notes.length).toBe(1);
  store.close();
});

test('finger scroll and pinch navigate while a resting hand during pen contact cannot pan or draw', async ({page}) => {
  await open(page);
  const client = await page.context().newCDPSession(page);
  const scroll = () => page.locator('.sla-viewer').evaluate(el=>el.scrollTop);
  const touch = (type, ...points) => client.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map(([x,y],id)=>({x,y,id})),
  });
  await pen(client,'mousePressed',480,300);
  await touch('touchStart',[600,440]);
  await touch('touchMove',[600,350]);
  await touch('touchEnd');
  await pen(client,'mouseMoved',550,310);
  await pen(client,'mouseReleased',550,310,0);
  expect(await scroll()).toBe(0);
  await expect(page.locator('[data-ink-id]')).toHaveCount(1);
  await page.waitForTimeout(200);
  await touch('touchStart',[500,450]);
  await touch('touchMove',[500,330]);
  await touch('touchEnd');
  await expect.poll(scroll).toBeGreaterThan(60);
  await touch('touchStart',[500,300],[600,300]);
  await touch('touchMove',[475,300],[625,300]);
  await touch('touchEnd');
  await expect(page.getByLabel('Zoom')).toHaveValue('1.5');
  await expect(page.locator('[data-ink-id]')).toHaveCount(1);
});

test('the eraser only changes the active layer and a clear can be undone', async ({page}) => {
  await open(page);
  const client = await page.context().newCDPSession(page);
  const strokes = page.locator('[data-ink-id]');
  for (const name of ['Practice','Corrections']) {
    await button(page,'Ink layers').click();
    await button(page,name).click();
    if (name === 'Corrections') await button(page,'Highlighter').click();
    await pen(client,'mousePressed',490,380);
    await pen(client,'mouseReleased',520,380);
  }
  await expect(strokes).toHaveCount(2);
  await expect(strokes.last()).toHaveAttribute('opacity','.38');
  await button(page,'Ink layers').click();
  await button(page,'Toggle Practice on all pages').click();
  const download = page.waitForEvent('download');
  await button(page,'Download PDF with visible ink').click();
  const exported = await PDFDocument.load(await readFile(await (await download).path()));
  const annotations = exported.getPage(0).node.Annots();
  expect(annotations.size()).toBe(1);
  const mark = annotations.lookup(0, PDFDict);
  expect(mark.get(PDFName.of('Subtype')).toString()).toBe('/Ink');
  expect(mark.has(PDFName.of('AP'))).toBe(true);
  const groups = exported.catalog.lookup(PDFName.of('OCProperties'), PDFDict).lookup(PDFName.of('OCGs'), PDFArray);
  expect(groups.size()).toBe(1);
  expect(groups.lookup(0, PDFDict).get(PDFName.of('Name')).decodeText()).toBe('Corrections');
  await button(page,'Toggle Practice on all pages').click();
  await page.keyboard.press('Escape');
  await button(page,'Stroke eraser').click();
  await pen(client,'mousePressed',490,380);
  await pen(client,'mouseReleased',520,380);
  await expect(strokes).toHaveCount(1);
  await expect(strokes.first()).toHaveAttribute('opacity','1');
  await button(page,'Undo stroke').click();
  await button(page,'Ink layers').click();
  await button(page,'Clear this page').click();
  await expect(strokes).toHaveCount(1);
  await page.keyboard.press('Escape');
  await button(page,'Undo stroke').click();
  await expect(strokes).toHaveCount(2);
});
