import { test, expect } from '@playwright/test';

// Small reproducible warm-run sample; no universal timing threshold.
test('large post loads, edits, exports and renders a separate snapshot', async ({ page, browser }) => {
  const records = [];
  let fixture;
  for (let sample = 0; sample < 8; sample++) {
    await page.goto('/');
    const textbox = page.getByRole('textbox', { name: 'Document editor' });
    await expect(textbox).toBeVisible();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => {
      const button = document.getElementById('long-post');
      button.addEventListener('click', () => {
        const start = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => performance.measure('ble:load-two-frames', { start, end: performance.now() })));
      }, { once: true, capture: true });
    });
    await page.getByRole('button', { name: 'Load long post' }).click();
    await expect(textbox.locator(':scope > :is(h2,p,ol)')).toHaveCount(600);
    await expect(textbox.locator('p').filter({ hasText: /Review \d+: / })).toHaveCount(20);
    await expect(textbox.getByRole('heading', { name: 'Field report 20' })).toBeAttached();
    if (!fixture) {
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      const json = await page.getByRole('textbox', { name: 'Document text' }).inputValue();
      const doc = JSON.parse(json);
      const nodes = function* walk(node) { yield node; for (const child of node.content ?? []) yield* walk(child); };
      const all = [...nodes(doc.doc)];
      fixture = { bytes: Buffer.byteLength(JSON.stringify(doc)), topLevel: doc.doc.content.length, nodes: all.length,
        words: all.filter(n => n.type === 'text').map(n => n.text.trim()).join(' ').split(/\s+/).length };
      await page.evaluate(() => performance.clearMeasures('ble:export-json'));
    }
    const firstParagraph = textbox.locator(':scope > p').first();
    await firstParagraph.click(); await page.keyboard.press('End');
    await textbox.evaluate(el => {
      el.addEventListener('beforeinput', () => {
        const start = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => performance.measure('ble:input-two-frames', { start, end: performance.now() })));
      }, { once: true, capture: true });
    });
    await page.keyboard.insertText('!');
    await expect(firstParagraph).toContainText('!');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveValue(/!/);
    await page.getByRole('button', { name: 'Render preview' }).click();
    const preview = page.getByRole('region', { name: 'Read-only preview' });
    await expect(preview.locator('p').filter({ hasText: /Review \d+: / })).toHaveCount(20);
    await expect.poll(() => page.evaluate(() => performance.getEntriesByName('ble:input-two-frames').length)).toBe(1);
    const timing = await page.evaluate(() => Object.fromEntries(performance.getEntriesByType('measure').filter(x => x.name.startsWith('ble:')).map(x => [x.name, x.duration])));
    if (sample > 0) records.push(timing); // discard one warm-up
  }
  const summary = Object.fromEntries(Object.keys(records[0]).map(key => {
    const values = records.map(record => record[key]).sort((a, b) => a - b);
    return [key, { median: values[3].toFixed(1), min: values[0].toFixed(1), max: values[6].toFixed(1) }];
  }));
  console.log(JSON.stringify({ browser: browser.version(), fixture, warmSamples: 7, timingsMs: summary }, null, 2));
});
