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

async function openSqlite(page) {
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
  await expect(page.locator('.sla-viewer')).toHaveAttribute('aria-busy','false');
  return store;
}

test('pen pressure and dots survive SQLite reload, page zoom, hiding, erasing and undo', async ({page}) => {
  const store = await openSqlite(page);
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
  await button(page,'Partial eraser').click();
  await pen(client,'mousePressed',450,280);
  await pen(client,'mouseMoved',450,420);
  await expect(strokes.first()).not.toHaveAttribute('d',first);
  await page.keyboard.press('Escape');
  await pen(client,'mouseReleased',450,420,0);
  await expect(strokes.first()).toHaveAttribute('d',first);
  await pen(client,'mousePressed',450,280);
  await pen(client,'mouseReleased',450,420,0);
  await expect(strokes).toHaveCount(3);
  await button(page,'Undo stroke').click();
  await expect(strokes).toHaveCount(2);
  await button(page,'Redo stroke').click();
  await expect.poll(() => store.load().notes.length).toBe(3);
  const pieces = store.load().notes.filter(n => n.anchor.points.length > 1);
  expect(pieces).toHaveLength(2);
  expect(pieces[0].metadata).toEqual(pieces[1].metadata);
  expect(pieces[0].anchor.points.at(-1)[0]).toBeLessThan(pieces[1].anchor.points[0][0]);
  await page.reload();
  await expect(strokes).toHaveCount(3);
  await button(page,'Partial eraser').click();
  await button(page,'Eraser settings').click();
  await button(page,'Erase whole strokes').click();
  await page.keyboard.press('Escape');
  await pen(client,'mousePressed',415,350);
  await pen(client,'mouseMoved',485,350);
  await pen(client,'mouseReleased',485,350,0);
  await expect(strokes).toHaveCount(1);
  await button(page,'Undo stroke').click();
  await expect(strokes).toHaveCount(3);
  await button(page,'Redo stroke').click();
  await expect(strokes).toHaveCount(1);
  await button(page,'Ink layers').click();
  await button(page,'Hide on this page').click();
  await expect(strokes).toHaveCount(0);
  await button(page,'Show on this page').click();
  await expect(strokes).toHaveCount(1);
  const atFit = await strokes.first().boundingBox();
  await page.getByLabel('Zoom').selectOption('1.5');
  await expect(page.locator('.sla-viewer')).toHaveAttribute('aria-busy','false');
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
  await button(page,'Partial eraser').click();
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

test('the preview reaches the same curved tip as the saved stroke', async ({page}) => {
  await open(page);
  const client = await page.context().newCDPSession(page);
  const live = page.locator('[data-page-number="1"] .sla-ink path:not([data-ink-id])');
  await pen(client,'mousePressed',520,340);
  for (let i=1; i<=32; i++) {
    await pen(client,'mouseMoved',500+20*Math.cos(i*Math.PI/64),340+20*Math.sin(i*Math.PI/64));
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  const preview = await live.getAttribute('d');
  expect(preview).toBeTruthy();
  await pen(client,'mouseReleased',500,360,0);
  await expect(page.locator('[data-ink-id]')).toHaveAttribute('d',preview);
});

test('zoom retains the painted page and two fingers pan with or without a pinch', async ({page}) => {
  await open(page);
  const client = await page.context().newCDPSession(page);
  const viewer = page.locator('.sla-viewer');
  const sheet = page.locator('[data-page-number="1"]');
  await sheet.evaluate(el => {
    window.flashes = [];
    const viewer = el.closest('.sla-viewer');
    new MutationObserver(() => {
      const canvas = el.querySelector('canvas');
      if (!el.isConnected || !canvas?.width || !canvas.height) window.flashes.push('empty');
      if (getComputedStyle(el.parentElement,'::after').content !== 'none') window.flashes.push('placeholder');
      if (document.querySelector('.load-overlay')?.getClientRects().length) window.flashes.push('badge');
    }).observe(viewer.parentElement,{childList:true, attributes:true, subtree:true});
  });
  const gesture = async (from,to) => {
    for (const [type,pts] of [['touchStart',from],['touchMove',to],['touchEnd',[]]]) {
      await client.send('Input.dispatchTouchEvent',{type,touchPoints:pts.map(([x,y],id)=>({x,y,id}))});
    }
    await expect(viewer).toHaveAttribute('aria-busy','false');
  };
  const initial = await sheet.boundingBox();
  await gesture([[450,400],[650,400]],[[280,330],[680,330]]);
  await expect(page.getByLabel('Zoom')).toHaveValue('2');
  const location = async () => {
    const box = await sheet.boundingBox();
    return [Math.round(box.x+(550-initial.x)*2),Math.round(box.y+(400-initial.y)*2)];
  };
  await expect.poll(location).toEqual([480,330]);
  await gesture([[400,360],[600,360]],[[455,420],[655,420]]);
  await expect.poll(location).toEqual([535,390]);
  await expect(page.getByLabel('Zoom')).toHaveValue('2');
  await page.getByLabel('Zoom').selectOption('1');
  await expect(viewer).toHaveAttribute('aria-busy','false');
  expect(await page.evaluate(()=>window.flashes)).toEqual([]);
});

test('lifting a pinch at a page break keeps both painted pages in place through the redraw', async ({page}) => {
  await open(page);
  const client = await page.context().newCDPSession(page);
  const viewer = page.locator('.sla-viewer');
  await expect(viewer.locator('.sla-slot').nth(1)).toHaveAttribute('aria-busy','false');
  await viewer.evaluate(el => { el.scrollTop = el.firstElementChild.offsetHeight - 135; });
  const touch = (type, radius) => client.send('Input.dispatchTouchEvent', {
    type, touchPoints: radius ? [-1,1].map((sign,id) => ({id, x:537+sign*radius, y:350})) : [],
  });
  for (const [from,to] of [[103,288],[288,112],[112,252],[252,103]]) {
    await touch('touchStart',from);
    await touch('touchMove',to);
    await viewer.evaluate(root => {
      const slots = [...root.children].slice(0,2);
      const geometry = () => slots.flatMap(slot => {
        const canvas = slot.querySelector('canvas');
        if (!canvas?.width || !canvas.height) throw new Error('missing PDF bitmap');
        const rect = canvas.getBoundingClientRect();
        return [rect.left,rect.top,rect.width,rect.height];
      });
      const preview = geometry();
      const shifts = [];
      function check() {
        const max = Math.max(...geometry().map((v,i)=>Math.abs(v-preview[i])));
        if (max > 1) shifts.push(max);
      }
      // Sample the release itself and every frame, including while PDF.js is busy.
      root.addEventListener('pointerup',check,{once:true});
      let frame;
      function sample() { check(); frame = requestAnimationFrame(sample); }
      sample();
      window.finishTrace = () => { cancelAnimationFrame(frame); check(); return shifts; };
    });
    await touch('touchEnd');
    await expect(viewer).toHaveAttribute('aria-busy','false');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.evaluate(() => window.finishTrace())).toEqual([]);
  }
});

async function drag(client, start, ...points) {
  await pen(client,'mousePressed',...start,.25);
  for (const p of points) await pen(client,'mouseMoved',...p,.84);
  await pen(client,'mouseReleased',...(points.at(-1) ?? start),0);
}

test('lasso moves, resizes and rotates multiple strokes as one edit through zoom, SQLite and export', async ({page}) => {
  const store = await openSqlite(page);
  const client = await page.context().newCDPSession(page);
  const frame = page.locator('[data-ink-selection]');
  const strokes = page.locator('[data-ink-id]');
  const center = async locator => {
    const {x,y,width,height} = await locator.boundingBox();
    return [x+width/2,y+height/2];
  };
  await drag(client,[400,320],[500,320]);
  await drag(client,[440,360]);
  await drag(client,[210,340],[420,340],[850,340]);
  await expect.poll(()=>store.load().notes.length).toBe(3);
  const original = store.load().notes;
  const first = page.locator('[data-ink-id="'+original[0].id+'"]');
  const start = await first.boundingBox();
  await button(page,'Select ink').click();
  await drag(client,[365,300],[545,300],[545,390],[365,390],[365,300]);
  await expect(frame).toHaveAttribute('data-ink-selection','2');

  // Escape while dragging rolls back just the preview.
  await pen(client,'mousePressed',450,340);
  await pen(client,'mouseMoved',560,420);
  await expect(first).toHaveAttribute('transform',/matrix/);
  await page.keyboard.press('Escape');
  await pen(client,'mouseReleased',560,420,0);
  await expect(first).not.toHaveAttribute('transform',/matrix/);
  expect(await first.boundingBox()).toEqual(start);

  await drag(client,[450,340],[560,420]);
  await expect.poll(async () => (await first.boundingBox())?.x).toBeCloseTo(start.x+110,0);
  const moved = await first.boundingBox();
  expect(moved.y-start.y).toBeCloseTo(80,0);
  await button(page,'Undo stroke').click();
  expect(await first.boundingBox()).toEqual(start);
  await button(page,'Redo stroke').click();
  expect(await first.boundingBox()).toEqual(moved);

  const [x,y] = await center(frame.locator('[data-resize="2"]'));
  const [px,py] = await center(frame.locator('[data-resize="0"]'));
  await drag(client,[x,y],[x+(x-px)*.5,y+(y-py)*.5]);
  await expect.poll(async () => (await first.boundingBox())?.width / moved.width).toBeCloseTo(1.5,1);
  const larger = await first.boundingBox();
  const [cx,cy] = await center(frame.locator('rect'));
  const knob = await center(frame.locator('[data-rotate]'));
  await drag(client,knob,[cx+cy-knob[1],cy]);
  await expect.poll(()=>{
    const points = store.load().notes[0].anchor.points;
    return points[0][0] - points.at(-1)[0];
  }).toBeCloseTo(0,0);
  const rotated = await first.boundingBox();
  expect(rotated.height).toBeCloseTo(larger.width,0);
  expect(rotated.width).toBeLessThan(10);
  const saved = store.load().notes;
  expect(saved[2]).toEqual(original[2]);
  expect(saved.map(n=>n.id)).toEqual(original.map(n=>n.id));
  for (const i of [0,1]) {
    expect(saved[i].anchor.size/original[i].anchor.size).toBeCloseTo(1.5,1);
    expect(saved[i].metadata).toEqual(original[i].metadata);
    expect(saved[i].anchor.points.map(p=>p.slice(2))).toEqual(original[i].anchor.points.map(p=>p.slice(2)));
  }
  await page.getByLabel('Zoom').selectOption('1.25');
  await expect(page.locator('.sla-viewer')).toHaveAttribute('aria-busy','false');
  await expect(frame).toHaveAttribute('data-ink-selection','2');
  expect((await first.boundingBox()).height/rotated.height).toBeCloseTo(1.25,1);
  await button(page,'Delete selected ink').click();
  await expect(strokes).toHaveCount(1);
  await expect.poll(()=>store.load().notes.length).toBe(1);
  await button(page,'Undo stroke').click();
  await expect(strokes).toHaveCount(3);
  await expect.poll(()=>store.load().notes.length).toBe(3);
  await expect(page.locator('.save')).toHaveAttribute('title','Saved');
  await page.reload();
  await expect(first).toBeAttached();
  expect(await first.boundingBox()).toEqual(rotated);
  await button(page,'Ink layers').click();
  const download = page.waitForEvent('download');
  await button(page,'Download PDF with visible ink').click();
  const exported = await PDFDocument.load(await readFile(await (await download).path()));
  const marks = exported.getPage(0).node.Annots();
  const mark = Array.from({length:marks.size()},(_,i)=>marks.lookup(i, PDFDict))
    .find(m=>m.get(PDFName.of('NM')).decodeText()===original[0].id);
  const data = mark.lookup(PDFName.of('InkList'),PDFArray).lookup(0,PDFArray);
  expect(data.get(0).asNumber()).toBeCloseTo(saved[0].anchor.points[0][0],3);
  store.close();
});

test('mouse tap and pen lasso select only the active ink layer and leave navigation available', async ({page}) => {
  await open(page);
  const client = await page.context().newCDPSession(page);
  await drag(client,[420,325],[550,325]);
  await button(page,'Ink layers').click();
  await button(page,'Corrections').click();
  await button(page,'Highlighter').click();
  await drag(client,[420,325],[550,325]);
  await button(page,'Select ink').click();
  const frame = page.locator('[data-ink-selection]');
  await page.mouse.click(480,325);
  await expect(frame).toHaveAttribute('data-ink-selection','1');
  await page.keyboard.press('Escape');
  await expect(frame).toHaveCount(0);
  await drag(client,[380,275],[580,275],[580,365],[380,365]);
  await expect(frame).toHaveAttribute('data-ink-selection','1');
  await page.mouse.move(460,325);
  await page.mouse.down();
  await page.mouse.move(480,415);
  await page.mouse.up();
  const marks = page.locator('[data-ink-id]');
  expect((await marks.first().boundingBox()).y).toBeLessThan(330);
  expect((await marks.last().boundingBox()).y).toBeGreaterThan(400);
  await page.mouse.click(300,500);
  await expect(frame).toHaveCount(0);
  await expect(marks).toHaveCount(2);
});
