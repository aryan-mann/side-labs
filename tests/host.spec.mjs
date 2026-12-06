import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

test('a generic selection command can apply a local edit once; stale and destroyed contexts refuse changes', async ({ page }) => {
  const script = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { createBlockEditor } from '@side-labs/block-editor';
      const original = { version: 1, doc: { type: 'doc', content: [
        {type: 'paragraph', content: [{type: 'text', text: 'Original'}]},
      ] } };
      window.editor = createBlockEditor(document.querySelector('main'), {
        document: original,
        selectionActions: [{ label: 'Capture range', run: context => { window.captured = context; } }],
      });
    ` }, bundle: true, format: 'iife', write: false,
  });
  await page.setContent('<main></main>');
  await page.addStyleTag({ content: await readFile(new URL('../packages/block-editor/dist/style.css', import.meta.url), 'utf8') });
  await page.addScriptTag({ content: script.outputFiles[0].text });
  const area = page.getByRole('textbox', { name: 'Document editor' });
  const action = page.getByRole('button', { name: 'Capture range' });
  await area.getByText('Original').dblclick();
  await action.click();
  expect(await page.evaluate(() => window.captured.text)).toBe('Original');
  expect(await page.evaluate(() => window.captured.replaceText('Edited'))).toBe(true);
  await expect(area).toHaveText('Edited');
  expect(await page.evaluate(() => window.captured.replaceText('Stale'))).toBe(false);
  expect(await page.evaluate(() => window.editor.undo())).toBe(true);
  await expect(area).toHaveText('Original');
  await area.locator('p').evaluate(paragraph => {
    paragraph.parentElement.focus();
    window.getSelection().setBaseAndExtent(paragraph.firstChild, 0, paragraph.firstChild, paragraph.textContent.length);
  });
  await expect.poll(() => page.evaluate(() => window.editor.captureSelection()?.text)).toBe('Original');
  expect(await page.evaluate(() => {
    const live = window.editor.captureSelection();
    window.editor.destroy();
    return live.replaceText('Destroyed');
  })).toBe(false);
});

async function independentHost(page, contents, styles) {
  const script = await build({ stdin: { resolveDir: process.cwd(), contents }, bundle: true, format: 'iife', write: false });
  await page.setContent('<main><div id="host"></div><div id="reader"></div></main>');
  for (const file of styles) await page.addStyleTag({ content: await readFile(new URL(`../packages/block-editor/dist/${file}`, import.meta.url), 'utf8') });
  await page.addScriptTag({ content: script.outputFiles[0].text });
}

test('a host can own chrome and autosave while edits and document loads stay distinct', async ({ page }) => {
  await independentHost(page, `
    import { createBlockEditor } from '@side-labs/block-editor';
    const doc = text => ({version:2,doc:{type:'doc',content:[{type:'paragraph',...(text ? {content:[{type:'text',text}]} : {})}]}});
    window.events = []; window.selection = [];
    window.editor = createBlockEditor(document.querySelector('#host'), {
      document: doc('First note'), ui: false, label: 'Note body', placeholder: 'Write here',
      onDocumentChange: e => window.events.push(e), onSelectionChange: e => window.selection.push(e),
    });
    window.loadOther = () => window.editor.setDocument(doc(''));
  `, ['content.css', 'editor.css']);
  await page.addStyleTag({ content: '#host .ble-editor { color: rebeccapurple; min-height: 11rem; }' });
  const editor = page.getByRole('textbox', { name: 'Note body' });
  await expect(editor).toHaveCSS('color', 'rgb(102, 51, 153)');
  await expect(editor).toHaveCSS('min-height', '176px');
  await expect(page.getByRole('button', { name: 'Block reorder handle' })).toHaveCount(0);
  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  expect(await page.evaluate(() => window.editor.getSelectionState().canUndo)).toBe(true);
  await page.evaluate(() => window.loadOther());
  await expect(editor).toHaveAttribute('aria-placeholder', 'Write here');
  await expect(editor).toHaveAttribute('data-empty', '');
  expect(await editor.evaluate(el => getComputedStyle(el, '::before').content)).toBe('"Write here"');
  expect(await page.evaluate(() => window.editor.getSelectionState().canUndo)).toBe(false);
  await editor.click(); await page.keyboard.type('/');
  await expect(page.getByRole('group', { name: 'Insert block' })).toBeHidden();
  expect(await page.evaluate(() => {
    const events = window.events.map(e => [e.source, e.getDocument().doc.content[0].content?.[0]?.text ?? '']);
    window.editor.destroy();
    return [events, window.events[0].getDocument().doc.content[0].content[0].text, window.selection.length > 0];
  })).toEqual([[['edit', 'First note!'], ['load', ''], ['edit', '/']], 'First note!', true]);
});

test('custom components keep their own styles and their editor, inspector and reader scopes end on unmount', async ({ page }) => {
  await independentHost(page, `
    import { createBlockEditor } from '@side-labs/block-editor';
    import { mountDocument } from '@side-labs/block-editor/document';
    const documentData = { version: 2, doc: { type: 'doc', content: [{type:'visual',attrs:{kind:'host',props:{}}}] } };
    window.aborted = []; window.captures = {};
    const record = (kind, signal) => {
      window.captures[kind] = signal;
      signal.addEventListener('abort', () => window.aborted.push(kind), {once:true});
    };
    const registry = {host:{label:'Host preview',defaults:{},validate:p=>p,
      render(_p,dom,ctx){record(ctx.mode,ctx.signal); const el=dom.createElement('div');el.textContent='Host content';return el;},
      inspect(_p,ctx){record('inspect',ctx.signal);window.staleApply=ctx.apply;const form=ctx.dom.createElement('section');
        const action=ctx.dom.createElement('button');action.className='host-action';action.textContent='Host picker';form.append(action);return form;},
    }};
    window.editor = createBlockEditor(document.querySelector('#host'), {document:documentData, registry});
    window.reader = mountDocument(documentData, {registry});
    document.querySelector('#reader').append(window.reader.element);
  `, ['style.css']);
  await page.addStyleTag({ content: '.host-action{display:inline-flex;width:7rem;padding:0;border:2px solid fuchsia;background:yellow}' });
  expect(await page.evaluate(() => window.editor.inspectBlock())).toBe(true);
  const inspector = page.getByRole('dialog', { name: 'Edit host settings' });
  const action = inspector.getByRole('button', { name: 'Host picker' });
  await expect(action).toHaveCSS('display', 'inline-flex');
  await expect(action).toHaveCSS('padding', '0px');
  await expect(action).toHaveCSS('border-top-color', 'rgb(255, 0, 255)');
  await expect(action).toHaveCSS('background-color', 'rgb(255, 255, 0)');
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();
  expect(await page.evaluate(() => {
    let rejected = false; try { window.staleApply({}); } catch { rejected = true; }
    window.reader.destroy(); window.editor.destroy();
    return [rejected, window.aborted.sort(), document.querySelector('#reader').childElementCount];
  })).toEqual([true, ['editor', 'inspect', 'reader'], 0]);
});

test('a host picker can use its own portal and authenticated asset previews never enter JSON', async ({ page }) => {
  await page.goto('/'); // Give the mock host a real origin for its object URLs.
  await independentHost(page, `
    import { createBlockEditor } from '@side-labs/block-editor';
    import { mountDocument } from '@side-labs/block-editor/document';
    import { createMediaRegistry } from '@side-labs/block-editor/media';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="green"/></svg>';
    window.picks = 0; window.resolves = []; window.revoked = [];
    const registry = createMediaRegistry({
      allowURLSources: false,
      pickAsset({kind,signal,dom}) {
        window.picks++; window.pickSignal = signal;
        return new Promise(resolve => {
          const button = dom.createElement('button'); button.textContent = 'Choose private file';
          button.addEventListener('click', () => { button.remove(); resolve({assetId:'file-42',alt:'Private photograph'}); });
          signal.addEventListener('abort', () => { button.remove(); resolve(null); }, {once:true});
          dom.body.prepend(button);
        });
      },
      resolveAsset({assetId,kind},{mode,signal}) {
        window.resolves.push([assetId,kind,mode]);
        if (assetId === 'slow') return new Promise(resolve => { window.finishStale = resolve; window.staleSignal = signal; });
        if (assetId === 'unavailable') return null;
        const url = URL.createObjectURL(new Blob([svg], {type:'image/svg+xml'}));
        signal.addEventListener('abort', () => { window.revoked.push(mode); URL.revokeObjectURL(url); }, {once:true});
        return url;
      },
    });
    const mediaDoc = items => ({version:2,doc:{type:'doc',content:[{type:'visual',attrs:{kind:'media',props:{layout:'gallery',items}}}]}});
    window.editor = createBlockEditor(document.querySelector('#host'), {document:mediaDoc([]), registry});
    window.openReader = doc => { window.reader = mountDocument(doc, {registry}); document.querySelector('#reader').append(window.reader.element); };
    window.openSlow = () => window.openReader(mediaDoc([{assetId:'slow',alt:'Slow',caption:''}]));
    window.openUnavailable = () => window.openReader(mediaDoc([{assetId:'unavailable',alt:'Unavailable',caption:''}]));
  `, ['style.css', 'media.css']);
  const manage = page.getByRole('button', { name: 'Manage images' });
  await manage.click();
  const popup = page.getByRole('dialog', { name: 'Manage images' });
  await expect(popup.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => window.picks)).toBe(0);
  await expect(popup.getByRole('button', { name: 'Add image', exact: true })).toHaveCount(0);
  await popup.getByRole('button', { name: 'Add from library' }).click();
  await page.getByRole('button', { name: 'Choose private file' }).click();
  await expect(popup).toBeVisible();
  await expect(popup.getByLabel('Alt text')).toHaveValue('Private photograph');
  expect(await page.evaluate(() => window.editor.getDocument().doc.content[0].attrs.props.items)).toEqual([]);
  await popup.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(popup).toBeHidden();
  const image = page.getByRole('img', { name: 'Private photograph' });
  await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(8);
  const doc = await page.evaluate(() => window.editor.getDocument());
  expect(doc.doc.content[0].attrs.props.items).toEqual([{ assetId:'file-42', alt:'Private photograph', caption:'' }]);
  expect(JSON.stringify(doc)).not.toContain('blob:');
  await page.evaluate(data => window.openReader(data), doc);
  await expect(page.locator('#reader').getByRole('img', { name: 'Private photograph' })).toHaveCount(1);
  expect(await page.evaluate(() => window.resolves)).toEqual([['file-42', 'image', 'editor'], ['file-42', 'image', 'reader']]);
  expect(await page.evaluate(() => { window.reader.destroy(); window.editor.destroy(); return window.revoked.sort(); })).toEqual(['editor','reader']);
  await page.evaluate(() => { window.openSlow(); window.reader.destroy(); window.finishStale('https://assets.example.test/late.png'); });
  expect(await page.evaluate(() => window.staleSignal.aborted)).toBe(true);
  await expect(page.locator('#reader')).toBeEmpty();
  await page.evaluate(() => window.openUnavailable());
  await expect(page.locator('#reader')).toContainText('Library image unavailable.');
});

test('host-defined DOM serializes only kind and versioned JSON config, with validated undoable settings', async ({ page }) => {
  await independentHost(page, `
    import { createBlockEditor } from '@side-labs/block-editor';
    import { mountDocument } from '@side-labs/block-editor/document';
    const registry = { notice: {
      label:'Notice', defaults:{version:1,label:'Original'},
      validate(value) {
        if (value?.version !== 1 || typeof value.label !== 'string' || !value.label.trim()) throw new Error('A v1 notice needs a label.');
        return {version:1,label:value.label};
      },
      render(props, dom) {
        const aside = dom.createElement('aside'); aside.dataset.testid = 'host-notice';
        aside.textContent = props.label; return aside;
      },
      inspect(props, {dom, apply}) {
        const field = dom.createElement('input'); field.setAttribute('aria-label', 'Notice label'); field.value = props.label;
        const submit = dom.createElement('button'); submit.textContent = 'Apply notice';
        const alert = dom.createElement('p'); alert.setAttribute('role', 'alert');
        submit.onclick = () => { try { apply({version:props.version,label:field.value}); } catch (e) { alert.textContent = e.message; } };
        const panel = dom.createElement('div'); panel.append(field, submit, alert); return panel;
      },
    }};
    window.editor = createBlockEditor(document.querySelector('#host'), {registry});
    window.renderSaved = () => {
      const saved = JSON.parse(JSON.stringify(window.editor.getDocument()));
      document.querySelector('#reader').append(mountDocument(saved, {registry}).element);
      return saved;
    };
  `, ['style.css']);
  expect(await page.evaluate(() => window.editor.command('visual:notice'))).toBe(true);
  const notice = page.locator('#host').getByTestId('host-notice');
  await expect(notice).toHaveText('Original');
  await notice.dblclick();
  const dialog = page.getByRole('dialog', { name:'Edit notice settings' });
  const field = dialog.getByRole('textbox', { name:'Notice label' });
  await field.fill('');
  await dialog.getByRole('button', { name:'Apply notice' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('A v1 notice needs a label.');
  await expect(notice).toHaveText('Original');
  const literal = '<strong>Plain text</strong>';
  await field.fill(literal);
  await dialog.getByRole('button', { name:'Apply notice' }).click();
  await expect(notice).toHaveText(literal);
  const saved = await page.evaluate(() => window.renderSaved());
  expect(saved.version).toBe(2);
  expect(saved.doc.content[0]).toEqual({ type:'visual', attrs:{kind:'notice',props:{version:1,label:literal}} });
  const preview = page.locator('#reader').getByTestId('host-notice');
  await expect(preview).toHaveText(literal);
  await expect(preview.locator('strong')).toHaveCount(0);
  expect(await page.evaluate(() => window.editor.undo())).toBe(true);
  await expect(notice).toHaveText('Original');
});
