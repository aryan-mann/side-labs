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
