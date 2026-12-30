import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { AppRuntime, BrowserStorage, HostKeyValueStorage } from '@side-labs/artifacts';
import { buildRunner } from '@side-labs/artifacts/runner';

let browser, files, storageFiles, browserFiles, sample;
const origin = 'https://shell.invalid';
const strict = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; worker-src 'self'; frame-src 'self'; frame-ancestors 'none'; connect-src 'none'",
  'X-Frame-Options': 'DENY',
};
before(async () => {
  files = await buildRunner();
  storageFiles = await buildRunner({ storage: true });
  browserFiles = await buildRunner({ browserStorage: true });
  sample = files['builder.md'].split('```tsx')[1].split('```')[0];
  browser = await chromium.launch();
});
after(async () => browser?.close());

// No server and no real host requests: fulfill only the approved asset set.
async function shell(t, assets = files) {
  const page = await browser.newPage({ viewport: { width: 390, height: 810 } });
  page.setDefaultTimeout(6000);
  const unexpected = [];
  t.after(async () => {
    await page.close();
    assert.deepEqual(unexpected, []);
  });
  page.on('pageerror', (e) => unexpected.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const runner =
      /^\/artifact-runner\/(runner\.html|parent\.mjs|runner\.mjs|runtime\.mjs|compiler\.js)$/.exec(
        url.pathname,
      );
    if (url.origin !== origin || (url.pathname !== '/' && !runner) || url.search) {
      unexpected.push(url.pathname);
      return route.abort();
    }
    if (!runner)
      return route.fulfill({
        contentType: 'text/html',
        headers: strict,
        body: '<!doctype html><main></main>',
      });
    const name = runner[1];
    return route.fulfill({
      body: assets[name],
      contentType: name === 'runner.html' ? 'text/html' : 'text/javascript',
      headers:
        name === 'runner.html' ? JSON.parse(assets['headers.json']) : { 'X-Content-Type-Options': 'nosniff' },
    });
  });
  await page.addInitScript(() => {
    if (window !== top) return;
    window.init = async () => {
      const { runPreview } = await import('/artifact-runner/parent.mjs');
      window.events = [];
      window.start = (source) => {
        window.session = runPreview(document.querySelector('main'), {
          source,
          ...window.options,
          onReady: () => events.push('ready'),
          onError: (message) => events.push('error: ' + message),
          onStop: () => events.push('stopped'),
        });
      };
    };
  });
  await page.goto(origin);
  await page.evaluate(() => init());
  const run = async (source) => {
    const count = await page.evaluate((source) => {
      start(source);
      return events.length;
    }, source);
    await page.waitForFunction((count) => events.length > count, count);
    return page.evaluate(() => events.at(-1));
  };
  return { page, run, inner: page.frameLocator('iframe').frameLocator('iframe') };
}

test('compiler returns the same complete package as Node and cannot take extra grants or code', async (t) => {
  const { page } = await shell(t);
  const [ok, extra] = await page.evaluate(async (source) => {
    const worker = new Worker('/artifact-runner/compiler.js');
    function send(input) {
      return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = () => reject(new Error('Compiler failed to start.'));
        worker.postMessage(input);
      });
    }
    try {
      return [
        await send({ id: 'first', source }),
        await send({ id: 'second', source, code: 'ignored', grants: { identity: true } }),
      ];
    } finally {
      worker.terminate();
    }
  }, sample);
  assert.deepEqual(ok, { id: 'first', pkg: AppRuntime().buildArtifact({ source: sample }) });
  assert.match(extra.error, /only id and TSX/);
  assert.doesNotMatch(files['artifacts.d.ts'], /artifacts\/(identity|kv|brainhome)/);
});

test('strict shell embeds the runner, previews a draft, and resets UI state on each explicit Run', async (t) => {
  const { page, run, inner } = await shell(t);
  const headers = JSON.parse(files['headers.json']);
  assert.equal(headers['X-Frame-Options'], 'SAMEORIGIN');
  assert.match(headers['Content-Security-Policy'], /connect-src 'none'/);
  assert.match(headers['Content-Security-Policy'], /frame-ancestors 'self'/);
  assert.doesNotMatch(headers['Content-Security-Policy'], /unsafe-eval/);
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(await run(sample), 'ready');
  const sandbox = page.frameLocator('iframe').locator('iframe');
  assert.equal(await sandbox.getAttribute('sandbox'), 'allow-scripts');
  assert.match(await sandbox.getAttribute('srcdoc'), /connect-src 'none'/);
  await inner.getByRole('button', { name: 'Count: 0' }).click();
  await inner.getByText('Count: 1').waitFor();
  assert.equal(await run(sample), 'ready');
  await inner.getByText('Count: 0').waitFor();
  assert.equal(await page.locator('iframe').count(), 1);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    session.dispose();
  });
  assert.equal(await page.locator('iframe').count(), 0);
  assert.deepEqual(await page.evaluate(() => events), ['ready', 'ready', 'stopped']);
});

test('invalid source, missing grants, oversized source and runtime errors do not disable subsequent previews', async (t) => {
  const { page, run, inner } = await shell(t);
  await assert.rejects(
    page.evaluate(() => start('x'.repeat(32769))),
    /32,768/,
  );
  assert.match(await run('export default function Broken( {'), /error: .*line 1/);
  assert.match(
    await run(`import { kv } from '@artifacts/kv'; export default function App(){return <p/>}`),
    /Missing grant/,
  );
  assert.match(await run('export default function App(){return <img/>}'), /Unsupported preview element/);
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(
    await run(
      `export default function App(){return <button onClick={()=>{throw new Error('after paint')}}>Stop</button>}`,
    ),
    'ready',
  );
  await inner.getByText('Stop').click();
  await page.waitForFunction(() => events.at(-1).includes('after paint'));
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(await run(sample), 'ready');
});

test('zero-grant app cannot use host identity, storage, DOM or fetch', async (t) => {
  const { run, inner } = await shell(t);
  const source = `import { useState, useEffect } from 'react';
    import { identity,kv } from '@artifact/sdk';
    export default function App(){
      const [state,set]=useState('checking');
      useEffect(()=>{Promise.allSettled([identity(),kv.get('example'),fetch('https://shell.invalid/probe')])
        .then(values=>set(values.every(v=>v.status==='rejected') && typeof document==='undefined' && typeof localStorage==='undefined'?'isolated':'unexpected access'))},[]);
      return <p>{state}</p>
    }`;
  assert.equal(await run(source), 'ready');
  await inner.getByText('isolated').waitFor();
});

test('late compiler and window messages cannot replace a newer draft; hiding cancels the session', async (t) => {
  const { page, run, inner } = await shell(t);
  const compiling = page.waitForEvent('request', (r) => r.url().endsWith('/compiler.js'));
  await page.evaluate(() => start('export default function App(){return <p>Stale</p>}'));
  await compiling;
  await page.evaluate(() => {
    window.session.dispose();
    window.postMessage({ type: 'ready' }, location.origin);
  });
  assert.equal(await run(sample), 'ready');
  await inner.getByText('Count: 0').waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.deepEqual(await page.evaluate(() => events), ['ready', 'stopped']);
  assert.equal(await page.locator('iframe').count(), 0);
  await assert.rejects(
    page.evaluate((source) => start(source), sample),
    /visible tab/,
  );
});

const memo = `import { useKV } from '@artifacts/kv';
export default function Memo(){
 const [n, save, {loading, saving, error}] = useKV('KEY', 0);
 if(error) return <p>{error}</p>;
 return loading ? <p>Loading</p> : <button disabled={saving} onClick={()=>save(n+1)}>Value {n}</button>;
}`;

async function storageHost(page) {
  await page.evaluate(() => {
    const store = new Map();
    window.calls = [];
    window.grant = (account, app, keys = []) => {
      window.options = {
        globalKeys: keys,
        kv: async (request, signal) => {
          const { method, key, json } = request;
          if (signal.aborted) throw new Error('Unexpected call');
          const shared = key.startsWith('global.');
          if (shared && !keys.includes(key)) throw new Error('Shared key not authorized');
          const partition = JSON.stringify([account, shared ? null : app, key]);
          calls.push({ method, key });
          if (method === 'get') return { found: store.has(partition), json: store.get(partition) ?? null };
          if (method === 'set') store.set(partition, json);
          else if (method === 'delete') store.delete(partition);
          return null;
        },
      };
    };
  });
}

test('KV target: no automatic grant, saved private state survives edits, exact approved global keys cross apps but not accounts', async (t) => {
  const { page, run, inner } = await shell(t, storageFiles);
  await storageHost(page);
  assert.match(storageFiles['artifacts.d.ts'], /artifacts\/kv/);
  assert.doesNotMatch(storageFiles['artifacts.d.ts'], /artifacts\/identity/);
  assert.match(JSON.parse(storageFiles['headers.json'])['Content-Security-Policy'], /connect-src 'none'/);
  const shared = 'global.shoppingList';
  assert.match(await run(memo), /Missing grant/);
  const open = async (account, app, key, allow = [], extra = '') => {
    await page.evaluate((args) => grant(...args), [account, app, allow]);
    assert.equal(await run(memo.replace('KEY', key) + extra), 'ready');
  };
  const button = (n) => inner.getByRole('button', { name: `Value ${n}` });
  await open('one', 'planner', 'list');
  await button(0).click();
  await button(1).waitFor();
  await open('one', 'planner', 'list', [], '\n// Saved revision two');
  await button(1).waitFor();
  await open('one', 'copy', 'list');
  await button(0).waitFor();
  await open('other', 'planner', 'list');
  await button(0).waitFor();
  await open('one', 'planner', shared, [shared]);
  await button(0).click();
  await button(1).waitFor();
  await open('one', 'cart', shared, [shared]);
  await button(1).waitFor();
  await open('other', 'cart', shared, [shared]);
  await button(0).waitFor();
  const count = await page.evaluate(() => calls.length);
  await open('one', 'cart', shared, ['global.shopping']);
  await inner.getByText('Shared key not granted.').waitFor();
  await open('one', 'cart', shared, [], '\n// @global global.shoppingList');
  await inner.getByText('Shared key not granted.').waitFor();
  assert.equal(await page.evaluate(() => calls.length), count);
  await page.evaluate(() => {
    window.options = undefined;
  });
  assert.match(await run(memo), /Missing grant/);
  assert.equal(await page.evaluate(() => localStorage.length), 0);
});

test('KV target: validates grants, isolates namespaces and bounds writes before the host callback', async (t) => {
  const { page, run, inner } = await shell(t, storageFiles);
  await storageHost(page);
  for (const list of [
    ['*'],
    ['global.'],
    ['global.*'],
    ['global.-x'],
    ['global.x', 'global.x'],
    Array.from({ length: 9 }, (_, i) => 'global.k' + i),
  ]) {
    await assert.rejects(
      page.evaluate((keys) => {
        grant('one', 'a', keys);
        start('');
      }, list),
      /shared key|shared keys/i,
    );
  }
  await page.evaluate(() => grant('one', 'planner', ['global.allowed']));
  const source = `import {useState} from 'react'; import {kv} from '@artifacts/kv';
    export default function App(){const [text,set]=useState('test');return <button onClick={async()=>{
      const results=await Promise.allSettled([kv.get('global.x'),kv.set('global.allowed.more',1),kv.delete('global.allowed.more'),kv.set('abc','🍏'.repeat(2100)),kv.get('bad/key'),kv.get('global.')]);
      if(!results.every(r=>r.status==='rejected'))return set('bad');
      await kv.set('global.allowed',null);
      if(await kv.get('global.allowed')!==null)return set('wrong null');
      await kv.delete('global.allowed');
      if(await kv.get('global.allowed')===undefined)set('done');
    }}>{text}</button>}`;
  assert.equal(await run(source), 'ready');
  await inner.getByText('test').click();
  await inner.getByText('done').waitFor();
  assert.deepEqual(
    await page.evaluate(() => calls),
    ['set', 'get', 'delete', 'get'].map((method) => ({ method, key: 'global.allowed' })),
  );
});

test('KV target: stop aborts pending operations, backend failures stay private, failed first paint cannot write', async (t) => {
  const { page, run, inner } = await shell(t, storageFiles);
  await page.evaluate(() => {
    window.calls = 0;
    window.options = {
      kv: async (request, signal) => {
        calls++;
        if (request.key === 'pending')
          return new Promise((resolve) => {
            signal.addEventListener('abort', () => {
              window.ended = true;
              resolve({ found: true, json: '1' });
            });
          });
        if (request.key === 'broken') return { found: true, json: 'not JSON' };
        throw new Error('private backend diagnostic');
      },
    };
  });
  assert.match(
    await run(
      `import {kv} from '@artifacts/kv'; kv.set('error',1); export default function A(){throw new Error('failed paint')}`,
    ),
    /error:/,
  );
  assert.equal(await page.evaluate(() => calls), 0);
  assert.equal(await run(memo.replace('KEY', 'pending')), 'ready');
  await page.waitForFunction(() => calls === 1);
  await page.evaluate(() => session.dispose());
  await page.waitForFunction(() => window.ended);
  for (const k of ['boom', 'broken']) {
    assert.equal(await run(memo.replace('KEY', k)), 'ready');
    await inner.getByText('Storage request failed.').waitFor();
  }
  assert.equal(await page.evaluate(() => calls), 3);
});

test('local exports cannot silently replace a host-backed store', async () => {
  const runtime = AppRuntime({ plugins: [HostKeyValueStorage()] });
  const grants = { kv: { scope: 'shared', writers: 'all' } };
  const pkg = runtime.buildArtifact({ source: memo, requires: grants });
  assert.throws(() => runtime.check(pkg, {}), /requirements/);
  await assert.rejects(runtime.exportHTML(pkg, { artifactId: 'test', grants }), /host API/);
});

const localMemo = memo
  .replace('useKV', 'useBrowserStorage')
  .replace('useKV', 'useBrowserStorage')
  .replace('@artifacts/kv', '@artifact/browser');

test('browser: explicit grants, no identity, shared KV or standalone storage substitution', async (t) => {
  const runtime = AppRuntime({ plugins: [BrowserStorage()] });
  assert.throws(() => runtime.buildArtifact({ source: localMemo }), /Missing grant/);
  assert.throws(
    () => AppRuntime().buildArtifact({ source: localMemo, requires: { browserStorage: true } }),
    /Missing browser/,
  );
  const pkg = runtime.buildArtifact({ source: localMemo, requires: { browserStorage: true } });
  assert.throws(() => runtime.check(pkg, {}), /requirements/);
  await assert.rejects(
    runtime.exportHTML(pkg, { artifactId: 'private', grants: { browserStorage: true } }),
    /host API/,
  );
  await assert.rejects(buildRunner({ browserStorage: true, storage: true }), /one storage/);
  assert.match(browserFiles['artifacts.d.ts'], /declare module "@artifact\/browser"/);
  assert.match(browserFiles['builder.md'], /useBrowserStorage/);
  assert.doesNotMatch(files['builder.md'] + storageFiles['artifacts.d.ts'], /@artifact\/browser/);
  const { page, run, inner } = await shell(t, browserFiles);
  assert.match(await run(localMemo), /Missing grant/);
  await page.evaluate(() => {
    window.options = { browserKey: btoa('a'.repeat(32)) };
  });
  assert.match(await run(memo), /Missing grant/);
  assert.match(await run(localMemo.replace('useBrowserStorage', 'indexedDB')), /not available/);
  assert.equal(
    await run(`import {kv,identity} from '@artifact/sdk';import {useEffect,useState} from 'react';
  export default function App(){const [msg,set]=useState('waiting');useEffect(()=>{Promise.allSettled([identity(),kv.get('KEY'),new Promise((resolve,reject)=>{const db=indexedDB.open('artifact-browser-v1');db.onerror=()=>reject();db.onsuccess=()=>resolve()})]).then(r=>set(r.every(x=>x.status==='rejected') && typeof localStorage==='undefined'?'isolated':'leak'))},[]);return <p>{msg}</p>}`),
    'ready',
  );
  await inner.getByText('isolated').waitFor();
});

test('browser: commits across reload and edits, private per host binding, failed paint cannot write', async (t) => {
  const { page, run, inner } = await shell(t, browserFiles);
  const grant = async (name) =>
    page.evaluate((name) => {
      window.options = { browserKey: btoa(name.padEnd(32, '.')) };
    }, name);
  const value = (n) => inner.getByRole('button', { name: `Value ${n}` });
  await grant('one/planner');
  assert.match(
    await run(
      `import {storage} from '@artifact/browser';storage.set('KEY',9);export default function Bad(){throw Error('broken')}`,
    ),
    /error:/,
  );
  assert.equal(await run(localMemo), 'ready');
  await value(0).click();
  await value(1).waitFor();
  assert.equal(await run(localMemo.replaceAll('useBrowserStorage', 'useBrowser')), 'ready');
  await value(1).waitFor();
  await page.reload();
  await page.evaluate(() => init());
  for (const [name, expected] of [
    ['one/planner', 1],
    ['one/cart', 0],
    ['other/planner', 0],
    ['one/planner', 1],
  ]) {
    await grant(name);
    assert.equal(await run(localMemo + '\n// edited'), 'ready');
    await value(expected).waitFor();
  }
  assert.equal(
    await page.evaluate(async () => {
      const open = indexedDB.open('artifact-browser-v1');
      return new Promise((resolve) => {
        open.onsuccess = () => {
          const db = open.result;
          const cursor = db.transaction('values').objectStore('values').openCursor();
          cursor.onsuccess = () => {
            const row = cursor.result;
            resolve(
              row.key.every((k) => k instanceof ArrayBuffer && k.byteLength === 32) &&
                row.value.bytes.byteLength === 17 &&
                row.value.iv.byteLength === 12,
            );
            db.close();
          };
        };
      });
    }),
    true,
  );
});

test('browser: rejects invalid or oversized data and rolls back the 33rd key without losing earlier entries', async (t) => {
  const { page, run, inner } = await shell(t, browserFiles);
  await page.evaluate(() => {
    window.options = { browserKey: btoa('b'.repeat(32)) };
  });
  const source = `import {storage as db} from '@artifact/browser';import {useState} from 'react';
  export default function App(){const [msg,set]=useState('test');return <button onClick={async()=>{
    const results=await Promise.allSettled([db.get('global.x'),db.delete('bad/key'),db.set('test','🍏'.repeat(2100)),db.set('bad',undefined)]);
    if(!results.every(r=>r.status==='rejected'))return set('invalid data');
    for(let i=0;i<32;i++)await db.set('k'+i,i);
    try{await db.set('extra',null);return set('overflow')}catch{}
    if((await db.get('extra'))!==undefined || (await db.get('k31'))!==31)return set('rollback failed');
    await db.set('k10',null); if(await db.get('k10')!==null)return set('wrong null');
    await db.delete('k10');await db.set('extra',{saved:true});
    if((await db.get('extra')).saved && (await db.get('k10'))===undefined)set('done');
  }}>{msg}</button>}`;
  assert.equal(await run(source), 'ready');
  await inner.getByText('test').click();
  await inner.getByText('done').waitFor();
  await page.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', {
      get() {
        throw Error('private diagnostic');
      },
    });
  });
  assert.equal(await run(localMemo), 'ready');
  await inner.getByText('Storage request failed.').waitFor();
});

const configurable = `import { useOptions } from '@artifacts/options';
import { useState } from 'react';
export function Card({label='fallback', extra='-'}) {
  const [count, set] = useState(0);
  const {title, show, size, accent, variant} = useOptions({
    title: 'Notes', show: true, accent: '#FFCC66',
    size: { value: 48, min: 20, max: 90, step: 1 }, variant: ['Quiet', 'Bright'],
  });
  const text = [label, extra, title, show, size, accent, variant, count].join('|');
  return <button id="fictional-id" style={{ width: 320, height: 100 }} onClick={() => set(count+1)}>{text}</button>;
}`;

test('named root and hook: snapshot inputs, replace before and after startup without resetting state', async (t) => {
  const { page, inner } = await shell(t);
  await page.evaluate((source) => {
    window.schemas = [];
    window.options = {
      component: 'Card', props: { label: 'old' }, values: { title: 'old' },
      onOptions: (defs) => schemas.push(defs),
    };
    start(source);
    const props = { label: 'New', extra: 'kept' };
    session.setProps(props);
    props.label = 'mutated';
    session.setValues({ title: 'List', show: false, size: 60, accent: '#00ccff', variant: 'Bright' });
  }, configurable);
  await page.waitForFunction(() => events.length > 0);
  assert.deepEqual(await page.evaluate(() => events), ['ready']);
  const button = inner.getByRole('button');
  assert.equal(await button.textContent(), 'New|kept|List|false|60|#00ccff|Bright|0');
  await button.click();
  await inner.getByText('New|kept|List|false|60|#00ccff|Bright|1').waitFor();
  await page.evaluate(() => session.setProps({ label: 'Changed' }));
  await inner.getByText('Changed|-|List|false|60|#00ccff|Bright|1').waitFor();
  await page.evaluate(() => session.setValues({ title: 'Final', size: -9, variant: 'Unknown', stale: 1 }));
  await inner.getByText('Changed|-|Final|true|48|#FFCC66|Quiet|1').waitFor();
  await page.evaluate(() => { session.setProps({}); session.setValues({}); });
  await inner.getByText('fallback|-|Notes|true|48|#FFCC66|Quiet|1').waitFor();
  assert.deepEqual(await page.evaluate(() => schemas), [{
    title: { type: 'text', value: 'Notes' }, show: { type: 'boolean', value: true },
    accent: { type: 'color', value: '#FFCC66' }, size: { type: 'range', value: 48, min: 20, max: 90, step: 1 },
    variant: { type: 'select', value: 'Quiet', options: ['Quiet', 'Bright'] },
  }]);
});

test('trusted frame picks only rendered nodes in CSS pixels and highlights without intercepting clicks', async (t) => {
  const { page, run, inner } = await shell(t, await buildRunner({ edgeToEdge: true }));
  await page.evaluate(() => {
    window.hits = [];
    window.options = { component: 'Card', onInspect: (hit) => hits.push(hit) };
  });
  assert.equal(await run(configurable), 'ready');
  const button = inner.getByRole('button');
  await page.evaluate(() => {
    window.postMessage({ type: 'inspect', hit: { id: 99 } }, location.origin);
    session.inspectAt(50, 50);
    session.inspectAt(350, 50);
    session.inspectAt(-10, -10);
  });
  await page.waitForFunction(() => hits.length >= 3);
  const hits = await page.evaluate(() => window.hits);
  const id = hits[0].id;
  assert.ok(Number.isSafeInteger(id));
  assert.deepEqual(hits, [{ id, tag: 'button', elementId: 'fictional-id', text: await button.textContent(), x: 0, y: 0, width: 320, height: 100 }, null, null]);
  await page.evaluate((id) => session.highlight(id), id);
  await inner.locator('button[data-artifact-highlight]').waitFor();
  assert.equal(await button.evaluate((e) => getComputedStyle(e).outlineStyle), 'solid');
  await button.click();
  await inner.getByText(/Quiet\|1/).waitFor();
  await page.evaluate(() => session.highlight(null));
  await inner.locator('[data-artifact-highlight]').waitFor({ state: 'detached' });
  await page.evaluate(() => {
    session.dispose();
    session.inspectAt(10, 10);
    session.setProps({});
    session.setValues({});
    session.highlight(1);
  });
  assert.equal(await page.locator('iframe').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.hits), hits);
});

test('invalid options, reserved props and inherited exports cannot become control or grant messages', async (t) => {
  const { page, run, inner } = await shell(t);
  await page.evaluate(() => {
    window.options = { component: 'toString' };
  });
  assert.match(await run(configurable), /Expected an exported function/);
  await page.evaluate(() => {
    window.options = { props: { browserStorage: true, storage: true }, values: { kv: true } };
  });
  assert.match(await run(memo), /Missing grant/);
  const bad = `import { useOptions } from '@artifacts/options';
    export default function Bad(){useOptions({['__proto__']:true});return <p>bad</p>}`;
  assert.match(await run(bad), /reserved preview field/);
  assert.equal(await run(sample), 'ready');
  await assert.rejects(page.evaluate(() => session.setProps({ key: 1 })), /reserved/);
  await assert.rejects(page.evaluate(() => session.setValues({ n: Infinity })), /finite/);
  await assert.rejects(page.evaluate(() => session.setValues({ n: { grants: true } })), /finite/);
  await assert.rejects(page.evaluate(() => session.inspectAt(NaN, 0)), /finite/);
  await assert.rejects(page.evaluate(() => session.highlight('button')), /node ID/);
  await inner.getByText('Count: 0').click();
  await inner.getByText('Count: 1').waitFor();
});

test('reports committed defaults when props change, but never forwards malformed worker metadata', async (t) => {
  const { page, run, inner } = await shell(t);
  await page.evaluate(() => {
    window.schemas = [];
    window.options = { onOptions: (defs) => schemas.push(defs) };
  });
  const source = `import { useOptions } from '@artifacts/options';
    export default function Heading({title='First'}) {
      const options = useOptions({title});
      return <p>{options.title}</p>;
    }`;
  assert.equal(await run(source), 'ready');
  await page.evaluate(() => session.setProps({ title: 'Second' }));
  await inner.getByText('Second').waitFor();
  await page.waitForFunction(() => schemas.length === 2);
  // A worker can change its data between calling the hook and sending a paint.
  const invalid = source.replace('useOptions({title});',
    `useOptions(input); input.title = { extra: 'bad' };`).replace('const options', 'const input = {title}; const options');
  assert.match(await run(invalid), /could not render/);
  assert.deepEqual(await page.evaluate(() => schemas.map((s) => s.title.value)), ['First', 'Second']);
});

test('inspection selects the nearest marked target, not sibling text or arbitrary attributes', async (t) => {
  const { page, run, inner } = await shell(t);
  await page.evaluate(() => {
    window.hits = [];
    document.querySelector('main').style.height = '500px';
    window.options = { onInspect: (hit) => hits.push(hit) };
  });
  const source = `export default function App({plain=false}) {
    return <div>
      <section data-design-id="group" data-design-title="Group">
        <button id="save" data-designId={plain ? undefined : 'save-note'}
          data-designTitle={plain ? undefined : 'Save note'} data-unrelated="ignored">
          <span>Save</span><small>Shortcut: S</small>
        </button>
        <p data-design-title="Info"><em>More</em></p>
      </section>
      <button id="abc">Cancel</button>
      <button id={'x'.repeat(180)} data-design-id={'y'.repeat(180)} data-design-title={'z'.repeat(220)}>Long</button>
      <div style={{padding:10}}><span>Left</span><span>Right</span></div>
      <button data-designId={42} data-designTitle={true} data-design-other="no">Ignored</button>
      <button>{plain ? 'Switched' : 'Before'}</button>
    </div>;
  }`;
  assert.equal(await run(source), 'ready');
  async function pick(locator, padding = false) {
    const point = await locator.evaluate((element, padding) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x + (padding ? 2 : width / 2), y + (padding ? 2 : height / 2)];
    }, padding);
    const prev = await page.evaluate(([x, y]) => {
      session.inspectAt(x, y);
      return hits.length;
    }, point);
    await page.waitForFunction((prev) => hits.length > prev, prev);
    return page.evaluate(() => hits.at(-1));
  }
  const save = inner.getByText('Save', { exact: true });
  const button = inner.locator('#save');
  const hit = await pick(save);
  assert.equal(hit.tag, 'button');
  assert.equal(hit.text, 'Save');
  assert.equal(hit.designId, 'save-note');
  assert.equal(hit.designTitle, 'Save note');
  assert.equal(hit.elementId, 'save');
  assert.equal(hit.width, await button.evaluate((e) => e.getBoundingClientRect().width));
  await page.evaluate((id) => session.highlight(id), hit.id);
  await inner.locator('#save[data-artifact-highlight]').waitFor();
  assert.deepEqual(await button.evaluate((e) => e.getAttributeNames().filter((k) =>
    k.startsWith('data-') && k !== 'data-artifact-highlight')), []);
  const info = await pick(inner.getByText('More'));
  assert.equal(info.tag, 'p');
  assert.equal(info.designTitle, 'Info');
  assert.ok(!('designId' in info));
  const fallback = await pick(inner.getByText('Cancel'));
  assert.equal(fallback.tag, 'button');
  assert.equal(fallback.elementId, 'abc');
  assert.equal(fallback.text, 'Cancel');
  const long = await pick(inner.getByText('Long'));
  assert.equal(long.elementId, 'x'.repeat(128));
  assert.equal(long.designId, 'y'.repeat(128));
  assert.equal(long.designTitle, 'z'.repeat(200));
  const gap = await pick(inner.getByText('Left').locator('..'), true);
  assert.equal(gap.tag, 'div');
  assert.equal(gap.text, '');
  const ignored = await pick(inner.getByText('Ignored'));
  for (const field of ['designId', 'designTitle', 'elementId']) assert.ok(!(field in ignored));
  await page.evaluate(() => session.setProps({ plain: true }));
  await inner.getByText('Switched').waitFor();
  const changed = await pick(save);
  assert.equal(changed.tag, 'section');
  assert.equal(changed.designId, 'group');
  assert.equal(changed.designTitle, 'Group');
  assert.equal(changed.text, 'Save');
  assert.ok(!('elementId' in changed));
});
