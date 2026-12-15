import { test, expect } from '@playwright/test';
import { PDFDocument, PDFName, PDFString, degrees } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { openStore } from '../apps/annotate-demo/store.mjs';

async function fixture() {
  const doc = await PDFDocument.create();
  const first = doc.addPage([600, 480]);
  first.drawText('First line of the document', { x: 60, y: 400, size: 22 });
  first.drawText('Second line of the document', { x: 60, y: 356, size: 22 });
  const second = doc.addPage([500, 450]);
  second.setCropBox(30, 40, 400, 300);
  second.setRotation(degrees(90));
  second.drawText('Rotated text', { x: 80, y: 260, size: 24 });
  return Buffer.from(await doc.save());
}

async function openFile(page, buffer = null) {
  await page.goto('/annotate/index.html');
  await page.locator('input').setInputFiles({ name: 'test.pdf', mimeType: 'application/pdf', buffer: buffer ?? await fixture() });
  await expect(page.locator('.sla-viewer')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('alert')).toHaveCount(0);
}

test('dragging through gaps selects the nearby lines without swallowing out-of-order footnotes or a rotated margin', async ({ page }) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([600, 480]);
  const draw = (text, y) => sheet.drawText(text, { x: 60, y, size: 19 });
  draw('Two lines of ordinary body text', 420);
  draw('This is the end of the passage', 392);
  draw('Separate footnote', 270);
  draw('Contact information', 340);
  sheet.drawText('Vertical margin', { x: 24, y: 300, size: 14, rotate: degrees(90) });
  await openFile(page, Buffer.from(await doc.save()));
  const line = text => page.locator('.sla-text span').filter({ hasText: text });
  const a = await line('Two lines').boundingBox();
  const b = await line('This is').boundingBox();
  const side = await line('Vertical').boundingBox();
  const selected = () => page.evaluate(() => getSelection().toString().trim());
  await page.mouse.move(a.x + 1, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(side.x + side.width / 2, b.y + b.height / 2, { steps: 6 });
  await expect.poll(selected).toBe('Two lines of ordinary body text');
  await page.mouse.move(b.x + b.width + 8, b.y + b.height + 4);
  await expect.poll(selected).toMatch(/^Two lines of ordinary body text\s*This is the end of the passage$/);
  await page.mouse.up();
  await expect(page.getByRole('textbox', { name: 'Comment' })).toBeFocused();
  await expect(page.locator('.sla-highlight')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.quote')).not.toContainText(/Vertical|Contact|footnote/);
  const contact = await line('Contact').boundingBox();
  await page.mouse.move(contact.x + contact.width - 1, contact.y + contact.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x - 5, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.composer textarea')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.composer')).toHaveCount(0);
  await expect(page.locator('.quote').last()).toContainText(/This is the end of the passage\s*Contact information/);
  await line('Separate footnote').dblclick({ position: { x: 12, y: 10 } });
  await expect(page.locator('.composer textarea')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.quote').last()).toContainText('Separate');
});

test('a phone-sized thread mixes comments, questions and mock answers and reopens on the mark', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFile(page);
  await page.locator('.sla-text span').first().dblclick();
  const panel = page.getByRole('dialog', { name: 'Annotation thread' });
  await expect(panel).toBeInViewport({ ratio: 1 });
  const field = panel.getByRole('textbox');
  await field.fill('Interesting claim');
  await field.press('Enter');
  await expect(panel.locator('.message')).toHaveCount(1);
  await field.fill('What does this mean?');
  await panel.getByRole('button', { name: 'Question', exact: true }).click();
  await expect(field).toHaveValue('What does this mean?');
  await panel.getByRole('button', { name: 'Send question' }).click();
  await expect(panel.locator('.mock')).toContainText('Thinking');
  await expect(panel.locator('.mock')).toContainText('Mock AI');
  await expect(panel.locator('.mock')).toContainText('Let’s start');
  await expect(panel).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  const highlight = page.locator('.sla-highlight');
  await expect(highlight).toHaveCount(1);
  const mark = await highlight.boundingBox();
  await page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
  await expect(panel.locator('.message p')).toHaveCount(3);
  await expect(panel.locator('.message p').first()).toHaveText('Interesting claim');
  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  await field.fill('Unfinished thought');
  await page.keyboard.press('Escape');
  await page.locator('.notes-link').click();
  await page.getByLabel('Comment set').selectOption('B');
  await expect(highlight).toHaveCount(0);
  await page.getByLabel('Comment set').selectOption('A');
  await page.locator('.quote').click();
  await expect(field).toHaveValue('Unfinished thought');
  await panel.getByRole('button', { name: 'Delete annotation' }).click();
  await expect(highlight).toHaveCount(0);
  await expect(page.locator('.quote')).toHaveCount(0);
});

async function drag(page, x0, y0, x1, y1) {
  const area = await page.locator('.sla-page').boundingBox();
  await page.mouse.move(area.x + area.width * x0, area.y + area.height * y0);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * x1, area.y + area.height * y1, { steps: 4 });
  await page.mouse.up();
}

async function relative(locator) {
  return locator.evaluate(mark => {
    const p = mark.closest('.sla-page').getBoundingClientRect();
    const r = mark.getBoundingClientRect();
    return [(r.left - p.left) / p.width, (r.top - p.top) / p.height, r.width / p.width, r.height / p.height];
  });
}

test('React host captures multi-run text, switches sets and restores marks after layout changes', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await openFile(page);
  const spans = page.locator('.sla-text span');
  await expect(spans).toHaveCount(2);
  await spans.evaluateAll(([a, b]) => {
    window.getSelection().setBaseAndExtent(a.firstChild, 6, b.firstChild, 6);
  });
  await page.getByRole('button', { name: 'Keep highlight' }).click();
  const highlight = page.locator('.sla-highlight');
  await expect(highlight).toHaveCount(2);
  await expect(page.locator('section button').first()).toContainText('line of the document');
  const position = await relative(highlight.first());
  expect(position[0]).toBeGreaterThan(.15);
  expect(position[1]).toBeCloseTo(.13, 1);
  await page.locator('.notes-link').click();
  await page.locator('.quote').click();
  await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Keep this quote');
  await page.keyboard.press('Escape');
  await page.evaluate(() => { window.original = document.querySelector('.sla-page canvas'); });
  await page.locator('.notes-link').click();
  await page.getByLabel('Comment set').selectOption('B');
  await expect(highlight).toHaveCount(0);
  await expect(page.locator('textarea')).toHaveCount(0);
  await page.getByLabel('Comment set').selectOption('A');
  await page.locator('.quote').click();
  await expect(page.locator('textarea')).toHaveValue('Keep this quote');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.original === document.querySelector('.sla-page canvas'))).toBe(true);
  await page.getByLabel('Zoom').selectOption('1.5');
  await expect(highlight).toHaveCount(2);
  await expect(page.locator('.sla-viewer')).toHaveAttribute('aria-busy', 'false');
  const zoomed = await relative(highlight.first());
  zoomed.forEach((v, i) => expect(v).toBeCloseTo(position[i], 3));
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator('.sla-page canvas')).toHaveCSS('width', '561px');
  await expect(highlight).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(errors).toEqual([]);
});

test('native mouse selection stays usable over a saved highlight', async ({ page }) => {
  await openFile(page);
  const line = page.locator('.sla-text span').first();
  const b = await line.boundingBox();
  for (let i = 1; i <= 2; i++) {
    await page.mouse.move(b.x + 1, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 1, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Keep highlight' }).click();
    await expect(page.locator('.sla-highlight')).toHaveCount(i);
    await expect(page.locator('section').last()).toContainText('First line of the document');
  }
});

test('box preview, escape, reverse drag, navigation, and activation on a rotated crop', async ({ page }) => {
  await openFile(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.locator('.sla-text span')).toHaveText('Rotated text');
  const span = await relative(page.locator('.sla-text span'));
  expect(span[0]).toBeCloseTo(.73, 1);
  expect(span[1]).toBeCloseTo(.125, 2);
  await page.getByRole('button', { name: 'Draw box' }).click();
  const bounds = await page.locator('.sla-page').boundingBox();
  await page.mouse.move(bounds.x + 100, bounds.y + 120);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 300, bounds.y + 250);
  await expect(page.locator('.sla-preview')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.sla-box')).toHaveCount(0);
  await drag(page, .7, .4, .2, .1);
  const box = page.locator('.sla-box');
  await expect(box).toHaveCount(1);
  (await relative(box)).forEach((v, i) => expect(v).toBeCloseTo([.2,.1,.5,.3][i], 2));
  await page.getByRole('button', { name: 'Previous' }).click();
  await expect(box).toHaveCount(0);
  await page.locator('.notes-link').click();
  await page.getByText('p. 2 · Box').click();
  await expect(box).toHaveCount(1);
  await page.getByRole('button', { name: 'Draw box' }).click();
  await drag(page, .75, .2, .9, .3);
  await expect(box).toHaveCount(2);
  await expect(box.first()).not.toHaveAttribute('data-active');
  const b = await box.first().boundingBox();
  await page.mouse.click(b.x + 10, b.y + 10);
  await expect(box.first()).toHaveAttribute('data-active');
  await page.getByRole('button', { name: 'Delete annotation' }).click();
  await expect(box).toHaveCount(1);
});

/**
 * Mount the standalone viewer with the worker from the installed PDF.js package.
 * @param {import('@playwright/test').Page} page - Browser page for the independent host.
 */
async function standalone(page) {
  const script = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import { mountPdfViewer } from '@side-labs/annotate';
    import { GlobalWorkerOptions } from 'pdfjs-dist';
    GlobalWorkerOptions.workerSrc = '/fixture-worker.mjs';
    window.mount = mountPdfViewer;
  ` }, bundle: true, format: 'esm', write: false });
  await page.route('**/fixture-worker.mjs', route => route.fulfill({
    path: fileURLToPath(import.meta.resolve('pdfjs-dist/build/pdf.worker.min.mjs')), contentType: 'text/javascript',
  }));
  await page.goto('/');
  await page.setContent('<div id="host" style="width:300px"></div>');
  await page.addStyleTag({ content: await readFile('packages/annotate/dist/style.css', 'utf8') });
  await page.addScriptTag({ type: 'module', content: script.outputFiles[0].text });
  await page.waitForFunction(() => !!window.mount);
}

async function usePersistentHost(page) {
  await page.route('**/annotate/index.html', async route => {
    const response = await route.fetch();
    const html = (await response.text()).replace('<head>', '<head><meta name="annotate-mode" content="sqlite">');
    await route.fulfill({ response, body: html });
  });
}

test('SQLite threads survive reload, edits and deletion, and accidental selections stay transient', async ({ page }) => {
  const store = openStore(':memory:', 'paper');
  try {
    await usePersistentHost(page);
    const buffer = await fixture();
    await page.route('**/document.pdf', route => route.fulfill({ contentType: 'application/pdf', body: buffer }));
    await page.route('**/api/notes', route => {
      const req = route.request();
      if (req.method() === 'GET') return route.fulfill({ json: { name: 'paper.pdf', ...store.load() } });
      const status = store.save(req.postDataJSON());
      return route.fulfill({ status, json: { revision: store.load().revision } });
    });
    await page.goto('/annotate/index.html');
    const line = page.locator('.sla-text span').first();
    const field = page.locator('.composer textarea');
    await line.dblclick();
    await expect(field).toBeFocused();
    await page.locator('header').click();
    await expect(page.locator('.sla-highlight')).toHaveCount(0);
    await expect(page.locator('.quote')).toHaveCount(0);
    await line.dblclick();
    await expect(field).toBeFocused();
    await field.press('Escape');
    await expect.poll(() => store.load().notes.length).toBe(1);
    await page.reload();
    const quote = page.locator('.quote');
    await page.locator('.notes-link').click();
    await quote.click();
    await field.fill('First thought');
    await field.press('Enter');
    await page.getByRole('button', { name: 'Edit message' }).click();
    await field.fill('Edited thought');
    await field.press('Enter');
    await page.getByRole('button', { name: 'Question', exact: true }).click();
    await field.fill('Why?');
    await field.press('Enter');
    await field.press('Escape');
    await expect.poll(() => store.load().notes[0].messages?.length).toBe(3);
    await page.reload();
    await page.locator('.notes-link').click();
    await quote.click();
    await expect(page.locator('.message p').first()).toHaveText('Edited thought');
    await expect(page.locator('.mock')).toContainText('Mock AI');
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete annotation' }).click();
    await expect.poll(() => store.load().notes.length).toBe(0);
  } finally {
    store.close();
  }
});

test('React host shows pending PDF, failure and retry without reloading notes', async ({ page }) => {
  const buffer = await fixture();
  let attempts = 0;
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await usePersistentHost(page);
  await page.route('**/api/notes', route => route.fulfill({ json: {
    name: 'paper.pdf', documentId: 'paper', revision: 1,
    notes: [{ id: 'a', set: 'A', comment: 'Still saved', anchor: {
      documentId: 'paper', format: 'pdf', version: 1, kind: 'box', page: 1, rect: [1, 2, 3, 4],
    } }],
  } }));
  await page.route('**/document.pdf', async route => {
    if (++attempts === 1) {
      await pending;
      return route.fulfill({ status: 503, body: 'Unavailable' });
    }
    return route.fulfill({ contentType: 'application/pdf', body: buffer });
  });
  await page.goto('/annotate/index.html');
  await expect(page.getByRole('progressbar')).toBeVisible();
  await expect(page.locator('.sla-viewer')).toHaveAttribute('aria-busy', 'true');
  release();
  await expect(page.getByRole('alert')).toContainText('Could not open this PDF');
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.sla-box')).toHaveCount(1);
  await expect(page.locator('.load-overlay')).toHaveCount(0);
  await page.locator('.notes-link').click();
  await page.locator('.quote').click();
  await expect(page.locator('.message p')).toHaveText('Still saved');
  await page.getByRole('button', { name: 'Edit message' }).click();
  await expect(page.locator('textarea')).toHaveValue('Still saved');
  expect(attempts).toBe(2);
});

test('loading hooks distinguish progress, cancellation, render failure and recovery', async ({ page }) => {
  await standalone(page);
  const buffer = await fixture();
  await page.evaluate(bytes => {
    window.states = [];
    window.renders = [];
    window.opts = {
      source: new Uint8Array(bytes), documentId: 'example',
      onLoadingChange: s => states.push(s),
      onPageStateChange: s => renders.push([s.page, s.phase]),
    };
    window.viewer = window.mount(document.querySelector('#host'), opts);
  }, Array.from(buffer));
  await expect.poll(() => page.evaluate(() => states.at(-1)?.phase)).toBe('ready');
  expect(await page.evaluate(() => states[0])).toEqual({
    documentId: 'example', phase: 'loading', page: null, loaded: 0, total: buffer.length,
  });
  await page.evaluate(() => {
    viewer.update({ ...opts, page: 2 });
    viewer.update(opts);
  });
  await expect.poll(() => page.evaluate(() => renders)).toEqual([
    [1, 'rendering'], [1, 'ready'], [2, 'rendering'], [2, 'cancelled'], [1, 'rendering'], [1, 'ready'],
  ]);
  await page.evaluate(() => viewer.update({ ...opts, page: 50 }));
  expect(await page.evaluate(() => states.at(-1))).toMatchObject({ phase: 'error', page: 50 });
  await page.evaluate(() => viewer.update(opts));
  await expect.poll(() => page.evaluate(() => states.at(-1).phase)).toBe('ready');
  await page.evaluate(() => viewer.destroy());
});

test('continuous reader reports actual visibility, navigation and mark clicks, and releases distant canvases', async ({ page }) => {
  await standalone(page);
  const doc = await PDFDocument.create();
  for (let i = 1; i <= 15; i++) {
    const sheet = doc.addPage([300, 500]);
    sheet.drawText('Top of page ' + i, { x: 40, y: 450, size: 18 });
    sheet.drawText('Bottom of page ' + i, { x: 40, y: 25, size: 18 });
  }
  await page.evaluate(bytes => {
    document.querySelector('#host').style.setProperty('--sla-viewport-height', '240px');
    window.changes = [];
    window.loads = [];
    window.rendered = [];
    window.opts = {
      source: new Uint8Array(bytes), documentId: 'paper', mode: 'continuous', page: 1,
      annotations: [{ id: 'passage', anchor: { documentId: 'paper', format: 'pdf', version: 1,
        page: 1, kind: 'highlight', quote: 'Top', rects: [[40,450,70,465]] } }],
      onPageChange: (n, event) => changes.push([n, event.reason, event.documentId]),
      onLoadingChange: s => loads.push([s.page, s.phase]),
      onPageStateChange: s => { if (s.phase === 'ready') rendered.push(s.page); },
      onActivate: (id, anchor) => { window.clicked = [id, anchor.page, anchor.quote]; },
      onViewChange: view => { window.context = view; },
    };
    window.viewer = window.mount(document.querySelector('#host'), opts);
  }, Array.from(await doc.save()));
  await expect.poll(() => page.evaluate(() => window.context?.visible.map(v => v.text))).toEqual(['Top of page 1']);
  expect(await page.evaluate(() => changes)).toEqual([[1, 'open', 'paper']]);
  await expect.poll(() => page.evaluate(() => rendered)).toContain(2);
  expect(await page.evaluate(() => loads.filter(([n]) => n !== null))).toEqual([[1, 'rendering'], [1, 'ready']]);
  await page.locator('[data-page-number="1"]').click({ position: { x: 50, y: 45 } });
  expect(await page.evaluate(() => window.clicked)).toEqual(['passage', 1, 'Top']);
  await page.locator('.sla-viewer').evaluate(el => { el.scrollTop = 400; });
  await expect.poll(() => page.evaluate(() => window.context.visible.map(v => v.text)))
    .toEqual(['Bottom of page 1', 'Top of page 2']);
  await page.locator('.sla-viewer').evaluate(el => { el.scrollTop = 520; });
  await expect.poll(() => page.evaluate(() => changes.at(-1))).toEqual([2, 'scroll', 'paper']);
  expect(await page.evaluate(() => loads.at(-1))).toEqual([2, 'ready']);
  await page.evaluate(() => viewer.update({ ...opts, page: 12 }));
  await expect.poll(() => page.evaluate(() => viewer.getView()?.visible[0]?.text)).toBe('Top of page 12');
  expect(await page.evaluate(() => changes.at(-1))).toEqual([12, 'navigate', 'paper']);
  expect(await page.locator('.sla-page canvas').count()).toBeLessThanOrEqual(4);
  await expect(page.locator('[data-page-number="1"]')).toHaveCount(0);
  await page.evaluate(() => viewer.update(opts));
  await expect(page.locator('.sla-highlight')).toHaveCount(1);
  await page.evaluate(() => viewer.destroy());
  expect(await page.evaluate(() => viewer.getView())).toBeNull();
});

test('compact toolbar and notes popover keep the reading position at desktop and phone widths', async ({ page }) => {
  await openFile(page);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 780 });
    const viewer = page.locator('.sla-viewer');
    const notes = page.locator('#notes');
    await expect(notes).toBeHidden();
    await expect(page.getByRole('button', { name: 'Draw box' })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('header')).toHaveCSS('height', width > 750 ? '54px' : '50px');
    await expect(viewer).toHaveAttribute('aria-busy', 'false');
    const before = await viewer.boundingBox();
    await page.locator('.notes-link').click();
    await expect(notes).toBeInViewport({ ratio: 1 });
    expect(await viewer.boundingBox()).toEqual(before);
    await page.keyboard.press('Escape');
    await expect(notes).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test('toolbar navigates embedded bookmarks, pages and reading modes', async ({ page }) => {
  const doc = await PDFDocument.create();
  for (let i = 1; i <= 8; i++) doc.addPage([400, 610]).drawText('Page text ' + i, { x: 40, y: 550 });
  const outline = doc.context.obj({ Type: 'Outlines' });
  const parent = doc.context.register(outline);
  const entry = doc.context.register(doc.context.obj({
    Title: PDFString.of('Internal bookmark'), Parent: parent, Dest: [doc.getPage(5).ref, 'XYZ', 0, 400, null],
  }));
  outline.set(PDFName.of('First'), entry);
  outline.set(PDFName.of('Last'), entry);
  doc.catalog.set(PDFName.of('Outlines'), parent);
  await openFile(page, Buffer.from(await doc.save()));
  await page.getByLabel('Reading mode').selectOption('continuous');
  await page.locator('.jump').click();
  const pageNumber = page.locator('.destinations.sections button span:last-child');
  expect(await pageNumber.evaluate(el => el.closest('.destinations').getBoundingClientRect().right
    - el.getBoundingClientRect().right)).toBeGreaterThanOrEqual(20);
  await page.getByText('Internal bookmark').click();
  await expect(page.locator('.jump')).toContainText('6 / 8');
  await expect(page.locator('[data-page-number="6"]')).toBeInViewport();
  await page.getByLabel('Reading mode').selectOption('single');
  await expect(page.locator('.sla-page')).toHaveCount(1);
  await expect(page.locator('.sla-text span')).toHaveText('Page text 6');
  await page.locator('.jump').click();
  await page.getByRole('button', { name: 'Pages', exact: true }).click();
  await page.getByRole('button', { name: 'Page 3', exact: true }).click();
  await expect(page.locator('.sla-text span')).toHaveText('Page text 3');
  await page.locator('.jump').click();
  await page.getByLabel('Go to page').fill('7');
  await page.getByLabel('Go to page').press('Enter');
  await expect(page.locator('.sla-text span')).toHaveText('Page text 7');
});

test('DOM host round trips PDF coordinates, rejects unrelated marks and cancels late loads', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await standalone(page);
  await page.evaluate(bytes => {
    window.events = [];
    window.loads = [];
    window.opts = {
      source: new Uint8Array(bytes), documentId: 'v1', tool: 'box', page: 2,
      onLoadingChange: s => loads.push([s.documentId, s.phase]),
      onBox: anchor => { window.anchor = JSON.parse(JSON.stringify(anchor)); },
      onPageReady: n => events.push(n), onError: e => events.push(e.message),
    };
    window.viewer = window.mount(document.querySelector('#host'), opts);
  }, Array.from(await fixture()));
  await expect(page.locator('.sla-viewer')).toHaveAttribute('aria-busy', 'false');
  await drag(page, .2, .1, .7, .4);
  const anchor = await page.evaluate(() => window.anchor);
  expect(anchor).toMatchObject({ kind: 'box', documentId: 'v1', page: 2, rect: [70, 100, 190, 250] });
  await page.evaluate(() => {
    viewer.update({ ...opts, annotations: [
      { id: 'ok', anchor }, { id: 'wrong', anchor: { ...anchor, documentId: 'v2' } },
      { id: 'broken', anchor: { ...anchor, rect: [] } },
    ] });
  });
  await expect(page.locator('.sla-box')).toHaveCount(1);
  await expect(page.locator('.sla-box')).toHaveAttribute('data-annotation-id', 'ok');
  await page.evaluate(() => {
    const pending = new Blob();
    pending.arrayBuffer = () => new Promise(resolve => { window.release = resolve; });
    viewer.update({ ...opts, source: pending, documentId: 'late' });
  });
  await page.waitForFunction(() => !!window.release);
  await page.evaluate(() => {
    viewer.update({ ...opts, page: 1 });
    window.release(new ArrayBuffer(0));
  });
  await expect(page.locator('.sla-text span')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => events)).toEqual([2, 1]);
  expect(await page.evaluate(() => loads.filter(([id]) => id === 'late'))).toEqual([['late', 'loading']]);
  expect(await page.evaluate(() => loads.at(-1))).toEqual(['v1', 'ready']);
  expect(await page.evaluate(() => {
    viewer.destroy();
    viewer.destroy();
    return opts.source.byteLength;
  })).toBeGreaterThan(0);
  await expect(page.locator('#host')).toBeEmpty();
  expect(errors).toEqual([]);
});
