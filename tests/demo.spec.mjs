import { test, expect } from '@playwright/test';
const editor = page => page.getByRole('textbox', { name: 'Document editor' });
const transfer = page => page.getByRole('textbox', { name: 'Document text' });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const status = page => page.getByRole('status');
const text = value => ({ type: 'text', text: value });
const paragraph = value => ({ type: 'paragraph', ...(value && { content: [text(value)] }) });
const model = (...content) => ({ version: 1, doc: { type: 'doc', content } });
async function loadJSON(page, document) {
  await page.getByLabel('Format').selectOption('json');
  await transfer(page).fill(JSON.stringify(document));
  await button(page, 'Import').click();
  await expect(status(page)).toHaveText('Imported JSON.');
}
async function blockTexts(page) {
  return editor(page).locator(':scope > :is(p,h1,h2,h3,ul,ol,.ble-visual)').allTextContents();
}

test.beforeEach(async ({ page }) => { await page.goto('/'); await expect(editor(page)).toBeVisible(); });

test('WYSIWYG authoring, slash navigation, inline marks, undo/redo and lists', async ({ page }) => {
  await loadJSON(page, model(paragraph('')));
  await editor(page).click();
  await page.keyboard.type('/heading');
  await expect(page.getByRole('group', { name: 'Insert block' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Draft');
  await expect(editor(page).getByRole('heading', { level: 2, name: 'Draft' })).toBeVisible();
  await page.keyboard.press('Shift+Home');
  await button(page, 'Bold').click();
  await expect(editor(page).locator('h2 strong')).toHaveText('Draft');
  await button(page, 'Undo').click();
  await expect(editor(page).locator('h2 strong')).toHaveCount(0);
  await button(page, 'Redo').click();
  await expect(editor(page).locator('h2 strong')).toHaveText('Draft');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/bullet'); await page.keyboard.press('Enter'); await page.keyboard.type('First');
  await page.keyboard.press('Enter'); await page.keyboard.type('Second');
  await page.keyboard.press('Tab');
  await expect(editor(page).locator('ul ul li')).toHaveText('Second');
  await page.keyboard.press('Shift+Tab');
  await expect(editor(page).locator('ul > li')).toHaveCount(2);
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
  await page.keyboard.type('/paragraph'); await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'Insert block' })).toBeHidden();
});

test('keyboard and real mouse drag move top-level blocks with structural undo', async ({ page }) => {
  await loadJSON(page, model(paragraph('Alpha'), paragraph('Bravo'), paragraph('Charlie')));
  await editor(page).getByText('Bravo').click();
  await page.keyboard.press('Alt+Shift+ArrowDown');
  expect(await blockTexts(page)).toEqual(['Alpha', 'Charlie', 'Bravo']);
  await button(page, 'Undo').click();
  expect(await blockTexts(page)).toEqual(['Alpha', 'Bravo', 'Charlie']);
  const source = editor(page).getByText('Alpha');
  const target = editor(page).getByText('Charlie');
  await source.hover();
  const handle = await button(page, 'Block reorder handle').boundingBox();
  const box = await target.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 35, box.y + box.height - 2, { steps: 8 });
  const guide = page.locator('.ble-guide');
  await expect(guide).toHaveAttribute('data-active', '');
  await expect(guide).toHaveCSS('opacity', '1');
  await expect(guide).toHaveCSS('transition-duration', '0.11s');
  await page.mouse.up();
  await expect(guide).not.toHaveAttribute('data-active', '');
  await expect(guide).toHaveCSS('opacity', '0');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(guide).toHaveCSS('transition-duration', '0s');
  expect(await blockTexts(page)).toEqual(['Bravo', 'Charlie', 'Alpha']);
  await button(page, 'Undo').click();
  expect(await blockTexts(page)).toEqual(['Alpha', 'Bravo', 'Charlie']);
});

test('demo has no chart commands; writing saves, reloads and renders read-only', async ({ page }) => {
  const textbox = editor(page);
  await expect(page.getByRole('button', { name: 'Chart', exact: true })).toHaveCount(0);
  await expect(textbox.locator('.ble-visual')).toHaveCount(0);
  await loadJSON(page, model(paragraph('')));
  await textbox.click();
  await page.keyboard.type('/chart');
  await expect(page.getByRole('button', { name: /chart/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await loadJSON(page, model(paragraph('Persist this.')));
  await button(page, 'Save locally').click();
  await expect(status(page)).toHaveText('Saved in this browser.');
  await page.reload(); await button(page, 'Load saved').click();
  expect(await blockTexts(page)).toEqual(['Persist this.']);
  await button(page, 'Render preview').click();
  const preview = page.getByRole('region', { name: 'Read-only preview' });
  await expect(preview.locator('[contenteditable="true"]')).toHaveCount(0);
  await expect(preview).toContainText('Persist this.');
});

test('legacy demo charts are rejected without rewriting local saves or the open document', async ({ page }) => {
  const old = JSON.stringify(model(paragraph('Old writing'), {type:'visual',attrs:{kind:'chart',props:{title:'Legacy'}}}));
  const key = 'side-labs.block-editor.demo.v1';
  await page.evaluate(([key, old]) => localStorage.setItem(key, old), [key, old]);
  const before = await blockTexts(page);
  await button(page, 'Load saved').click();
  await expect(status(page)).toContainText('visual kind is not registered');
  expect(await blockTexts(page)).toEqual(before);
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(old);
});

test('lazy interchange, HTML-free paste and atomic rejected import', async ({ page }) => {
  const scripts = [];
  page.on('request', req => { if (req.resourceType() === 'script') scripts.push(req.url()); });
  await page.reload();
  expect(scripts.some(url => url.includes('/interchange-'))).toBe(false);
  await loadJSON(page, model({ type: 'visual', attrs: { kind: 'bookmark', props: { url: 'https://example.com/', label: 'Reference' } } }));
  await page.getByLabel('Format').selectOption('mdx');
  await button(page, 'Export').click();
  await expect(transfer(page)).toHaveValue(/<Bookmark data="%7B/);
  expect(scripts.some(url => url.includes('/interchange-'))).toBe(true);
  await button(page, 'Import').click();
  await expect(status(page)).toContainText('Imported document');
  const before = await blockTexts(page);
  await transfer(page).fill('hello\n\n<Bookmark data={globalThis.shouldNotRun = 1} />');
  await button(page, 'Import').click();
  await expect(status(page)).not.toContainText('Imported document');
  expect(await blockTexts(page)).toEqual(before);
  expect(await page.evaluate(() => globalThis.shouldNotRun)).toBeUndefined();
  await loadJSON(page, model(paragraph('')));
  await editor(page).click();
  await editor(page).evaluate(el => {
    const data = new DataTransfer();
    data.setData('text/html', '<img src=x><script>globalThis.shouldNotRun=1</script>');
    data.setData('text/plain', '<img src=x>\nSecond line');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  expect(await blockTexts(page)).toEqual(['<img src=x>', 'Second line']);
  await expect(editor(page).locator('img, script')).toHaveCount(0);
});

test('mixed visual/list reordering and validated custom props render as inert text', async ({ page }) => {
  const literal = '<img src=x onerror="alert(1)">';
  const bookmark = { type: 'visual', attrs: { kind: 'bookmark', props: { label: literal, url: 'https://example.com/' } } };
  const list = { type: 'bullet_list', content: [{ type: 'list_item', content: [paragraph('Nested content')] }] };
  await loadJSON(page, model(paragraph('First'), bookmark, list));
  await editor(page).getByText('Nested content').click();
  await page.keyboard.press('Alt+Shift+ArrowUp');
  expect((await blockTexts(page))[1]).toContain('Nested content');
  await button(page, 'Render preview').click();
  const preview = page.getByRole('region', { name: 'Read-only preview' });
  await expect(preview.getByText(literal, { exact: true })).toBeVisible();
  await expect(preview.getByRole('img')).toHaveCount(0);
  await button(page, 'Undo').click();
  expect((await blockTexts(page))[1]).toContain(literal);
});

test('typing shortcuts, outline jumps, inline link validation and block actions', async ({ page }) => {
  await loadJSON(page, model(paragraph('')));
  const textbox = editor(page);
  await textbox.click();
  await page.keyboard.type('## First section');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Link title');
  const outline = page.getByRole('navigation', { name: 'Document outline' });
  await expect(outline.getByRole('button', { name: 'First section' })).toBeVisible();
  for (let i = 0; i < 'Link title'.length; i++) await page.keyboard.press('Shift+ArrowLeft');
  const toolbar = page.getByRole('toolbar', { name: 'Selection tools' });
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Edit selection link' }).click();
  await page.getByLabel('Link URL').fill('javascript:alert(1)');
  await button(page, 'Apply link').click();
  await expect(page.getByRole('alert')).toContainText('absolute http');
  await page.getByLabel('Link URL').fill('https://example.com/document');
  await button(page, 'Apply link').click();
  await expect(textbox.getByRole('link', { name: 'Link title' })).toHaveAttribute('href', 'https://example.com/document');
  await outline.getByRole('button', { name: 'First section' }).click();
  await expect(textbox).toBeFocused();
  await page.keyboard.type('Edited: ');
  await expect(textbox.getByRole('heading', { level: 2 })).toHaveText('Edited: First section');
  await textbox.getByRole('link').hover();
  await button(page, 'Block reorder handle').click();
  const actions = page.getByRole('group', { name: 'Block actions' });
  await actions.getByRole('button', { name: 'Duplicate block' }).click();
  await expect(textbox.getByRole('link')).toHaveCount(2);
  await button(page, 'Block reorder handle').click();
  await expect(actions.getByRole('button', { name: 'Code block' })).toBeDisabled();
  await actions.getByRole('button', { name: 'Callout' }).click();
  await expect(textbox.locator('aside a')).toHaveAttribute('href', 'https://example.com/document');
  await button(page, 'Block reorder handle').click();
  await actions.getByRole('button', { name: 'Delete block' }).click();
  await expect(textbox.getByRole('link')).toHaveCount(1);
  await button(page, 'Undo').click(); await expect(textbox.getByRole('link')).toHaveCount(2);
});

test('writing blocks survive save, preview and undo; code stays inert', async ({ page }) => {
  await button(page, 'Load writing blocks').click();
  const textbox = editor(page);
  await expect(textbox.locator('blockquote')).toContainText('next step');
  await expect(textbox.locator('aside')).toContainText('Open the outline');
  await expect(textbox.locator('pre code')).toHaveAttribute('data-language', 'js');
  await textbox.getByRole('checkbox', { name: 'Mark task complete' }).check();
  await expect(textbox.getByRole('checkbox', { name: 'Mark task complete' })).toHaveCount(0);
  await button(page, 'Undo').click();
  await expect(textbox.getByRole('checkbox', { name: 'Mark task complete' })).toHaveCount(1);
  await textbox.getByText('Try the Markdown typing shortcuts').click();
  await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.type('Next task');
  await expect(textbox.locator('.ble-tasks li')).toHaveCount(3);
  await button(page, 'Save locally').click();
  await page.reload(); await button(page, 'Load saved').click();
  await button(page, 'Render preview').click();
  const preview = page.getByRole('region', { name: 'Read-only preview' });
  await expect(preview.getByText('Next task')).toBeVisible();
  await expect(preview.getByRole('checkbox').first()).toBeDisabled();
  await expect(preview.locator('pre code')).toHaveAttribute('data-language', 'js');
  await expect(preview.getByRole('link', { name: 'Editor documentation' })).toHaveAttribute('href', 'https://prosemirror.net/docs/');
  await loadJSON(page, model(paragraph('')));
  await textbox.locator('p').click();
  await page.keyboard.type('```js'); await page.keyboard.press('Enter');
  await page.keyboard.type('<img src=x>');
  await expect(textbox.locator('pre code')).toContainText('<img src=x>');
  await expect(textbox.locator('img')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.keyboard.type('After code');
  await expect(textbox.locator('p')).toHaveText('After code');
});

test('saved snippets are independent copies', async ({ page }) => {
  const textbox = editor(page);
  await textbox.getByRole('heading', { name: 'Field notes' }).click();
  await page.getByLabel('Snippet name').fill('Opener');
  await button(page, 'Save snippet').click();
  await expect(status(page)).toHaveText('Saved snippet in this browser.');
  await page.reload();
  await page.getByLabel('Saved snippets').selectOption('Opener');
  await textbox.getByRole('heading', { name: 'Field notes' }).click();
  await button(page, 'Insert snippet').click();
  await expect(textbox.getByRole('heading', { name: 'Field notes' })).toHaveCount(2);
  await button(page, 'Delete snippet').click();
  await expect(textbox.getByRole('heading', { name: 'Field notes' })).toHaveCount(2);
  await button(page, 'Undo').click();
  await expect(textbox.getByRole('heading', { name: 'Field notes' })).toHaveCount(1);
});

test('local draft recovery is opt-in and restored explicitly', async ({ page }) => {
  await loadJSON(page, model(paragraph('Draft to recover')));
  await page.getByText('Draft recovery', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Keep a recovery copy in this browser' }).check();
  await expect(status(page)).toContainText('recovery is on');
  await page.reload();
  await expect(editor(page).getByRole('heading', { name: 'Field notes' })).toBeVisible();
  await page.getByText('Draft recovery', { exact: true }).click();
  await button(page, 'Restore draft').click();
  await expect(editor(page)).toHaveText('Draft to recover');
  await button(page, 'Clear draft').click();
  await button(page, 'Restore draft').click();
  await expect(status(page)).toContainText('No recovery copy');
});

async function insideViewport(locator) {
  await expect.poll(() => locator.evaluate(el => {
    const { top, bottom, left, right, width, height } = el.getBoundingClientRect();
    return el.hasAttribute('data-placement') && !el.hasAttribute('data-anchor-hidden') && width > 0 && height > 0 &&
      top >= -1 && left >= -1 && right <= innerWidth + 1 && bottom <= innerHeight + 1;
  })).toBe(true);
}

test('slash popup flips and scrolls within a short viewport and stays in bounds on resize', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 260 });
  await loadJSON(page, model(paragraph('')));
  const textBlock = editor(page).locator('p');
  await textBlock.click();
  await textBlock.evaluate(el => { window.scrollBy(0, el.getBoundingClientRect().top - innerHeight + 52); });
  await page.keyboard.type('/');
  const menu = page.getByRole('group', { name: 'Insert block' });
  await expect(menu).toHaveAttribute('data-placement', /^top/);
  await insideViewport(menu);
  expect(await menu.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await page.setViewportSize({ width: 220, height: 220 });
  await textBlock.evaluate(el => { window.scrollBy(0, el.getBoundingClientRect().top - innerHeight + 52); });
  await insideViewport(menu);
  await page.keyboard.type('quote'); await page.keyboard.press('Enter');
  await expect(editor(page).locator('blockquote')).toHaveCount(1);
});

test('selection toolbar tracks the selection and wraps on a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 330, height: 310 });
  await loadJSON(page, model(paragraph('Toolbar')));
  const textBlock = editor(page).locator('p');
  await textBlock.dblclick();
  await textBlock.evaluate(el => { window.scrollBy(0, el.getBoundingClientRect().top - 12); });
  const toolbar = page.getByRole('toolbar', { name: 'Selection tools' });
  await expect(toolbar).toHaveAttribute('data-placement', /^bottom/);
  await insideViewport(toolbar);
  await page.setViewportSize({ width: 238, height: 265 });
  await textBlock.evaluate(el => { window.scrollBy(0, el.getBoundingClientRect().top - 14); });
  await insideViewport(toolbar);
  await textBlock.evaluate(el => { window.scrollBy(0, el.getBoundingClientRect().top - innerHeight + 50); });
  await expect(toolbar).toHaveAttribute('data-placement', /^top/);
  await insideViewport(toolbar);
  await toolbar.getByRole('button', { name: 'Bold selection' }).click();
  await expect(textBlock.locator('strong')).toHaveText('Toolbar');
});

test('Delete and Backspace unquote at the start without deleting the preceding block', async ({ page }) => {
  const original = { version: 2, doc: { type: 'doc', content: [
    paragraph('Keep this block'), { type: 'blockquote', content: [{ type: 'text', text: 'Quoted text', marks: [{ type: 'strong' }] }] },
  ] } };
  for (const key of ['Delete', 'Backspace']) {
    await loadJSON(page, original);
    const box = editor(page);
    await box.locator('blockquote').click();
    await box.locator('blockquote strong').evaluate(el => {
      const textNode = el.firstChild;
      window.getSelection().setBaseAndExtent(textNode, 0, textNode, 0);
    });
    await expect.poll(() => page.evaluate(() => window.getSelection().anchorOffset)).toBe(0);
    await page.keyboard.press(key);
    await expect(box.locator('blockquote')).toHaveCount(0);
    await expect(box.locator('p').first()).toHaveText('Keep this block');
    await expect(box.locator('p strong')).toHaveText('Quoted text');
    await button(page, 'Undo').click();
    await expect(box.locator('blockquote strong')).toHaveText('Quoted text');
  }
});


test('moving immediately to the start of a newly typed quote preserves the first character', async ({ page }) => {
  await loadJSON(page, model(paragraph('')));
  const textbox = editor(page);
  await textbox.locator('p').click();
  await page.keyboard.type('/quote'); await page.keyboard.press('Enter'); await page.keyboard.type('Quote');
  for (let i = 0; i < 'Quote'.length; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await expect(textbox.locator('p')).toHaveText('Quote');
  await expect(textbox.locator('blockquote')).toHaveCount(0);
});

test('pointer drag previews the swap, then Escape restores the layout without committing', async ({ page }) => {
  await loadJSON(page, model(paragraph('Alpha'), paragraph('Bravo'), paragraph('Charlie')));
  const alpha = editor(page).getByText('Alpha', { exact: true });
  const bravo = editor(page).getByText('Bravo', { exact: true });
  const charlie = editor(page).getByText('Charlie', { exact: true });
  const start = await alpha.boundingBox();
  const bravoStart = await bravo.boundingBox();
  const charlieStart = await charlie.boundingBox();
  await alpha.hover();
  const grip = button(page, 'Block reorder handle');
  const handle = await grip.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(charlieStart.x + 34, charlieStart.y + charlieStart.height - 2, { steps: 12 });
  await expect.poll(async () => (await alpha.boundingBox()).y > bravoStart.y).toBe(true);
  await expect.poll(async () => Math.abs((await bravo.boundingBox()).y - start.y)).toBeLessThan(2);
  await expect.poll(async () => {
    const gripShift = (await grip.boundingBox()).y - handle.y;
    const blockShift = (await alpha.boundingBox()).y - start.y;
    return gripShift > 20 && Math.abs(gripShift - blockShift) < 2;
  }).toBe(true);
  // The visual positions have changed, but DOM order and history are untouched.
  expect(await blockTexts(page)).toEqual(['Alpha', 'Bravo', 'Charlie']);
  await page.keyboard.press('Escape');
  await expect(page.locator('.ble-shell')).not.toHaveAttribute('data-dragging', '');
  await expect.poll(async () => Math.abs((await alpha.boundingBox()).y - start.y)).toBeLessThan(2);
  await expect.poll(async () => Math.abs((await bravo.boundingBox()).y - bravoStart.y)).toBeLessThan(2);
  await expect.poll(async () => Math.abs((await grip.boundingBox()).y - handle.y)).toBeLessThan(2);
  await page.mouse.up();
  expect(await blockTexts(page)).toEqual(['Alpha', 'Bravo', 'Charlie']);
  await button(page, 'Undo').click();
  await expect(status(page)).toHaveText('Nothing to undo.');
});


test('keyboard focus keeps a subtle neutral outline and uses the component corners', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await loadJSON(page, model({type:'visual',attrs:{kind:'bookmark',props:{url:'https://example.com/'} }}));
  await button(page, 'Text').focus();
  await page.keyboard.press('Tab');
  const headingButton = button(page, 'H1');
  await expect(headingButton).toBeFocused();
  await expect(headingButton).toHaveCSS('outline-width', '1px');
  await expect(headingButton).toHaveCSS('outline-color', 'rgba(78, 86, 99, 0.68)');
  expect(await headingButton.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius))).toBeGreaterThan(0);
  const textbox = editor(page);
  await textbox.focus();
  await expect(textbox).toHaveCSS('outline-width', '1px');
  await expect(textbox).toHaveCSS('outline-color', 'rgba(78, 86, 99, 0.68)');
  expect(await textbox.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius))).toBeGreaterThan(0);
  const wrapper = textbox.locator('.ble-visual');
  const corner = await wrapper.locator('.ble-media-bookmark').evaluate(el => getComputedStyle(el).borderTopLeftRadius);
  await expect(wrapper).toHaveCSS('border-top-left-radius', corner);
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(textbox).toHaveCSS('outline-style', 'solid');
});

test('appearance follows live system changes by default and remembers explicit overrides', async ({ page }) => {
  const appearance = page.getByLabel('Appearance');
  const root = page.locator('html');
  const light = 'rgb(242, 244, 249)', dark = 'rgb(18, 21, 28)';
  await expect(appearance).toHaveValue('system');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('background-color', dark);
  await appearance.selectOption('light');
  await expect(root).toHaveCSS('background-color', light);
  await page.reload();
  await expect(appearance).toHaveValue('light');
  await expect(root).toHaveCSS('background-color', light);
  await page.emulateMedia({ colorScheme: 'light' });
  await appearance.selectOption('dark');
  await expect(root).toHaveCSS('background-color', dark);
  await page.reload();
  await expect(appearance).toHaveValue('dark');
  await expect(root).toHaveCSS('background-color', dark);
  await appearance.selectOption('system');
  await expect(root).toHaveCSS('background-color', light);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('background-color', dark);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveCSS('background-color', light);
});

test('dark appearance themes the editor, popups, and an existing read-only snapshot without edits', async ({ page }) => {
  const appearance = page.getByLabel('Appearance');
  await appearance.selectOption('light');
  await button(page, 'Load writing blocks').click();
  await button(page, 'Render preview').click();
  await button(page, 'Export').click();
  const before = await transfer(page).inputValue();
  const textbox = editor(page);
  const preview = page.getByRole('region', { name: 'Read-only preview' });
  const colors = async locator => locator.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.color, style.backgroundColor];
  });
  const light = {
    editor: await colors(page.locator('.sheet')), callout: await colors(textbox.locator('.ble-callout')),
    code: await colors(textbox.locator('pre')),
  };
  await appearance.selectOption('dark');
  await expect(page.locator('.sheet')).toHaveCSS('background-color', 'rgb(27, 32, 41)');
  await expect(textbox).toHaveCSS('color-scheme', 'dark');
  for (const [key, selector] of [['callout', '.ble-callout'], ['code', 'pre']]) {
    const dark = await colors(textbox.locator(selector));
    expect(dark[1]).not.toBe(light[key][1]);
    expect(dark).toEqual(await colors(preview.locator(selector)));
  }
  expect(await colors(page.locator('.sheet'))).not.toEqual(light.editor);
  await textbox.locator('aside').hover();
  await button(page, 'Block reorder handle').click();
  await expect(page.getByRole('group', { name: 'Block actions' })).toHaveCSS('background-color', 'rgb(35, 42, 55)');
  await page.keyboard.press('Escape');
  await button(page, 'Export').click();
  await expect(transfer(page)).toHaveValue(before);
  await button(page, 'Undo').click();
  await expect(status(page)).toHaveText('Nothing to undo.');
});

test('one media block switches layouts without losing its images, captions or order', async ({ page }) => {
  await button(page, 'Load media & layouts').click();
  const box = editor(page).locator('.ble-media');
  const select = editor(page).getByLabel('Media layout');
  await expect(select).toHaveValue('gallery');
  const images = box.locator('img');
  await expect(images).toHaveCount(3);
  await expect.poll(() => images.first().evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  const assets = await images.evaluateAll(items => items.map(img => [img.getAttribute('src'), img.alt]));
  const captions = await box.locator('figcaption').allTextContents();
  for (const layout of ['masonry', 'slideshow', 'carousel', 'image', 'gallery']) {
    await select.selectOption(layout);
    await expect(box).toHaveAttribute('data-layout', layout);
    expect(await images.evaluateAll(items => items.map(img => [img.getAttribute('src'), img.alt]))).toEqual(assets);
    expect(await box.locator('figcaption').allTextContents()).toEqual(captions);
    if (layout === 'slideshow' || layout === 'carousel') {
      await box.getByRole('button', { name: 'Next image' }).click();
      await expect(box.getByRole('status')).toHaveText('Image 2 of 3');
      await box.getByRole('group').focus();
      await page.keyboard.press('End');
      await expect(box.getByRole('status')).toHaveText('Image 3 of 3');
      if (layout === 'slideshow') await expect(box.locator('figure:not([hidden])')).toHaveCount(1);
    }
  }
  await button(page, 'Undo').click();
  await expect(select).toHaveValue('image');
  await button(page, 'Redo').click();
  await expect(select).toHaveValue('gallery');
  await editor(page).getByRole('button', { name: 'Manage images' }).click();
  const settings = page.getByRole('dialog', { name: 'Manage images' });
  await settings.getByRole('group', { name: 'Image 2' }).getByRole('button', { name: 'Move up' }).click();
  await settings.getByRole('group', { name: 'Image 1' }).getByLabel('Caption').fill('Caption updated');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(box.locator('figcaption').first()).toHaveText('Caption updated');
  await button(page, 'Render preview').click();
  const preview = page.getByRole('region', { name: 'Read-only preview' });
  await expect(preview.locator('.ble-media')).toHaveAttribute('data-layout', 'gallery');
  await expect(preview.locator('figcaption').first()).toHaveText('Caption updated');
  await expect(preview.getByLabel('Media layout')).toHaveCount(0);
});

test('external media does not load by default and bookmarks render without a fetch', async ({ page }) => {
  const requests = [];
  await page.route('https://assets.example.test/**', route => { requests.push(route.request().url()); return route.fulfill({ status: 404 }); });
  const visual = (kind, props) => ({ type: 'visual', attrs: { kind, props } });
  await loadJSON(page, model(
    visual('media', { layout: 'image', items: [{ src: 'https://assets.example.test/image.png', alt: 'External image', caption: '' }] }),
    visual('video', { src: 'https://assets.example.test/clip.webm' }),
    visual('bookmark', { url: 'https://assets.example.test/bookmark', label: 'Bookmark title' }),
  ));
  await button(page, 'Render preview').click();
  const preview = page.getByRole('region', { name: 'Read-only preview' });
  await expect(preview.getByRole('link', { name: 'Bookmark title' })).toHaveAttribute('href', 'https://assets.example.test/bookmark');
  await expect(preview.locator('img,video,iframe')).toHaveCount(0);
  expect(requests).toEqual([]);
  const imageRequest = page.waitForRequest('https://assets.example.test/image.png');
  await preview.getByRole('button', { name: 'Load image' }).click();
  await imageRequest;
  await expect(preview.getByRole('img', { name: 'External image' })).toBeVisible();
  await preview.getByRole('button', { name: 'Load video' }).click();
  await expect(preview.locator('video')).toHaveJSProperty('controls', true);
  await expect(preview.locator('video')).toHaveJSProperty('autoplay', false);
  expect(requests).not.toContain('https://assets.example.test/bookmark');
});

test('tables, collapsible sections and columns edit, undo, round-trip and render natively', async ({ page }) => {
  await loadJSON(page, model(paragraph('')));
  const box = editor(page);
  await box.locator('p').click();
  const modEnter = 'ControlOrMeta+Enter';
  await page.keyboard.type('/table');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Name');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Count');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Pines');
  await expect(box.locator('th')).toHaveText(['Name', 'Count']);
  await expect(box.locator('td').first()).toHaveText('Pines');
  await box.locator('th').first().hover();
  await button(page, 'Block reorder handle').click();
  await button(page, 'Add table row').click();
  await expect(box.locator('tr')).toHaveCount(3);
  await button(page, 'Undo').click();
  await expect(box.locator('tr')).toHaveCount(2);
  await box.locator('td').first().click();
  await page.keyboard.press(modEnter);
  await page.keyboard.type('/collapsible');
  await page.keyboard.press('Enter');
  await page.keyboard.type('More');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Details stay.');
  await expect(box.locator('.ble-toggle-summary')).toHaveText('More');
  await expect(box.locator('.ble-toggle-body')).toHaveText('Details stay.');
  await box.getByRole('button', { name: 'Collapse section' }).click();
  await expect(box.locator('.ble-toggle-body')).toBeHidden();
  await box.locator('.ble-toggle-summary').click();
  await page.keyboard.press(modEnter);
  await page.keyboard.type('/two columns');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Left');
  await box.locator('.ble-column').nth(1).locator('p').click();
  await page.keyboard.type('Right');
  await expect(box.locator('.ble-column')).toHaveText(['Left', 'Right']);
  await button(page, 'Export').click();
  expect(JSON.parse(await transfer(page).inputValue()).version).toBe(3);
  await button(page, 'Import').click();
  await button(page, 'Render preview').click();
  const preview = page.getByRole('region', { name: 'Read-only preview' });
  await expect(preview.getByRole('columnheader')).toHaveText(['Name', 'Count']);
  await expect(preview.locator('details')).toHaveJSProperty('open', false);
  await preview.locator('summary').click();
  await expect(preview.getByText('Details stay.')).toBeVisible();
  await expect(preview.locator('.ble-column')).toHaveText(['Left', 'Right']);
  await page.setViewportSize({ width: 360, height: 840 });
  const grid = preview.locator('.ble-columns');
  expect(await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
});

test('rich paste retains supported formatting without inserting or loading raw markup', async ({ page }) => {
  await loadJSON(page, model(paragraph('')));
  const box = editor(page);
  await box.locator('p').click();
  const urls = [];
  page.on('request', request => { if (request.url().includes('clipboard.example.test')) urls.push(request.url()); });
  await box.evaluate(el => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Heading\nBold italic docs bad\nOne\nTwo');
    data.setData('text/html', `<h2>Heading</h2><p><b style="font-weight: normal"><span style="font-weight: 700">Bold</span> <i>italic</i> <a href="https://example.test/docs">docs</a> <a href="javascript:alert(1)">bad</a></b></p><ol start="4"><li>One</li><li>Two</li></ol><img src="https://clipboard.example.test/a" onerror="alert(1)"><iframe src="https://clipboard.example.test/b"></iframe>`);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(box.getByRole('heading', { name: 'Heading' })).toBeVisible();
  await expect(box.locator('strong')).toHaveText('Bold');
  await expect(box.locator('em')).toHaveText('italic');
  await expect(box.getByRole('link')).toHaveAttribute('href', 'https://example.test/docs');
  await expect(box.locator('ol')).toHaveAttribute('start', '4');
  await expect(box.locator('ol li')).toHaveText(['One', 'Two']);
  await expect(box.locator('img,iframe')).toHaveCount(0);
  expect(urls).toEqual([]);
  await button(page, 'Undo').click();
  await expect(box).toHaveText('');
});

test('media settings anchor to their trigger, have one layout control, and return keyboard focus on close', async ({ page }) => {
  await button(page, 'Load media & layouts').click();
  const box = editor(page);
  const manage = box.getByRole('button', { name: 'Manage images' });
  await manage.click();
  const settings = page.getByRole('dialog', { name: 'Manage images' });
  await expect(settings).toBeVisible();
  await expect(manage).toHaveAttribute('aria-expanded', 'true');
  await expect(settings).not.toHaveAttribute('data-positioning', '');
  await expect(settings.getByLabel('Media layout')).toHaveCount(0);
  await expect(box.getByLabel('Media layout')).toHaveCount(1);
  const trigger = await manage.boundingBox(), popup = await settings.boundingBox();
  expect(popup.y >= trigger.y + trigger.height - 1 || popup.y + popup.height <= trigger.y + 1).toBe(true);
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(manage).toBeFocused();
  await expect(manage).toHaveAttribute('aria-expanded', 'false');
});
