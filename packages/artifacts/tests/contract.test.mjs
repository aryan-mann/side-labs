import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppRuntime, BrowserStorage, HostKeyValueStorage } from '@side-labs/artifacts';
import { buildRunner } from '@side-labs/artifacts/runner';
import { createBridge } from '@side-labs/artifacts/bridge';

const source = `import {storage, useBrowserStorage} from '@artifact/browser';
export default function Example(){const [n] = useBrowserStorage('n', 0);return <button onClick={()=>storage.delete('n')}>{n}</button>}`;
const grants = { browserStorage: true };

test('private storage has its own grant, not blanket browser permissions or remote KV', async () => {
  const runtime = AppRuntime({ plugins: [BrowserStorage(), HostKeyValueStorage()] });
  assert.throws(() => runtime.buildArtifact({ source, requires: { browser: true } }), /Unknown access/);
  assert.throws(
    () => runtime.buildArtifact({ source, requires: { kv: { scope: 'shared', writers: 'all' } } }),
    /Missing grant/,
  );
  assert.throws(
    () => runtime.buildArtifact({ source: source.replace('storage,', 'clipboard,'), requires: grants }),
    /not available/,
  );
  const pkg = runtime.buildArtifact({ source, requires: grants });
  assert.equal(runtime.check(pkg, grants).browserStorage, true);
  assert.throws(() => runtime.check(pkg, {}), /requirements/);
  const calls = [];
  const serve = createBridge(runtime.config, {
    artifactId: 'example',
    environment: 'preview',
    grants,
    signal: new AbortController().signal,
    browserStore: async (req) => {
      calls.push(req);
      return { found: false, json: null };
    },
  });
  const get = { type: 'rpc', id: 1, method: 'browser.get', key: 'n' };
  for (const request of [
    { ...get, method: 'kv.get' },
    { ...get, method: 'browser.clipboard' },
    { ...get, key: 'global.n' },
    { ...get, owner: 'elsewhere' },
  ]) {
    assert.equal((await serve(request)).ok, false);
  }
  assert.equal((await serve(get)).ok, true);
  assert.deepEqual(calls, [{ method: 'get', key: 'n' }]);
});

test('the generated guide and types teach only storage-specific names, and ship a compilable example', async () => {
  const files = await buildRunner({ browserStorage: true });
  const guide = files['builder.md'];
  for (const text of [guide, files['artifacts.d.ts']]) {
    assert.match(text, /\buseBrowserStorage\b/);
    assert.match(text, /\bstorage\b/);
    assert.doesNotMatch(text, /\buseBrowser\b|\bbrowser\.(?:get|set|delete)\b/);
  }
  const runtime = AppRuntime({ plugins: [BrowserStorage()] });
  const pkg = runtime.buildArtifact({ source: guide.split('```tsx')[1].split('```')[0], requires: grants });
  runtime.check(pkg, grants);
});

test('shared options contract normalizes fresh defaults and rejects unsafe or unbounded schemas', async () => {
  const { normalizeOptions } = await import('@side-labs/artifacts/options');
  const choices = ['Quiet', 'Bright'];
  const size = { value: 48, min: 20, max: 90, step: 1 };
  const defs = normalizeOptions({ title: 'Notes', show: true, accent: '#FFCC66', count: 0, size, variant: choices });
  assert.deepEqual(defs, {
    title: { type: 'text', value: 'Notes' }, show: { type: 'boolean', value: true },
    accent: { type: 'color', value: '#FFCC66' }, count: { type: 'number', value: 0 },
    size: { type: 'range', ...size }, variant: { type: 'select', value: 'Quiet', options: choices },
  });
  choices.push('Other');
  size.step = 5;
  assert.equal(defs.variant.options.length, 2);
  assert.equal(defs.size.step, 1);
  for (const schema of [null, [], { title: undefined }, { ref: true }, { ['__proto__']: 'bad' },
    { constructor: 'bad' }, { key: true }, { opt: [] }, { opt: [1] }, { opt: ['a', , 'b'] },
    { n: NaN }, { n: { value: 1, max: Infinity } }, { n: { value: 2, min: 3 } },
    { n: { value: 2, step: 0 } }, { n: { value: 2, extra: true } }, { t: 'x'.repeat(32769) },
    { opt: Array(501).fill('choice') }]) assert.throws(() => normalizeOptions(schema));
});

test('options are a built-in named import, not a plugin, grant, or extra compiler input', async () => {
  const runtime = AppRuntime();
  const source = runtime.generateDocs().files['options.md'].split('```tsx')[1].split('```')[0];
  const pkg = runtime.buildArtifact({ source });
  runtime.check(pkg, {});
  assert.throws(() => runtime.buildArtifact({ source, requires: { options: true } }), /Unknown access/);
  assert.throws(() => runtime.buildArtifact({ source: source.replace('useOptions', 'setOptions') }), /not available/);
  assert.throws(() => runtime.buildArtifact({ source: source.replace('{ useOptions }', 'useOptions') }), /named imports/);
  assert.throws(() => AppRuntime({ plugins: [{ kind: 'extension', name: 'options', methods: {}, version: '1' }] }), /extension/);
  await assert.rejects(buildRunner({ edgeToEdge: 1 }), /edgeToEdge/);
  const files = await buildRunner({ edgeToEdge: true });
  assert.match(files['builder.md'], /@artifacts\/options/);
  assert.match(files['artifacts.d.ts'], /declare module "@artifacts\/options"/);
  assert.doesNotMatch(files['headers.json'], /unsafe-eval|allow-same-origin/);
});
