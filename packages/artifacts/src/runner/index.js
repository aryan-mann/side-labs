import { readFile } from 'node:fs/promises';
import { AppRuntime, BrowserStorage, HostKeyValueStorage } from '../index.js';
import { bundle } from '../bundle.js';

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Isolated preview</title>
<style>html,body,main,iframe{width:100%;height:100%;margin:0;border:0}iframe:not([hidden]){display:block}</style>
<script type="module" src="./runner.mjs"></script></head><body><main></main></body></html>`;

// Node asset build, not a request handler. Deliberately closed to host plugins and arbitrary imports.
export async function buildRunner({ storage = false, browserStorage = false, edgeToEdge = false } = {}) {
  if (typeof edgeToEdge !== 'boolean') throw new Error('Expected a boolean edgeToEdge option.');
  if (typeof storage !== 'boolean') throw new Error('Expected a boolean storage option.');
  if (typeof browserStorage !== 'boolean' || (browserStorage && storage))
    throw new Error('Choose one storage target.');
  const surface = edgeToEdge ? 'height:100vh' : 'padding:clamp(12px,4vw,28px)';
  const runtime = AppRuntime({
    plugins: browserStorage ? [BrowserStorage()] : storage ? [HostKeyValueStorage()] : [],
    css: `*{box-sizing:border-box}button,input,textarea{font:inherit}button{cursor:pointer}button:disabled{cursor:default;opacity:.6}body{overflow-wrap:anywhere}#surface{${surface}}:focus-visible{outline:2px solid currentColor;outline-offset:3px}`,
  });
  const [built, compiler, parent, runner] = await Promise.all([
    runtime.prepare(),
    bundle('runner/compiler-worker.js', {
      'runtime:compiler-config': `export default ${JSON.stringify(runtime.config)}`,
    }),
    bundle('runner/parent.js', {}, 'esm'),
    readFile(new URL('runner.js', import.meta.url), 'utf8'),
  ]);
  const headers = {
    'Content-Security-Policy': built.csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"),
    'X-Frame-Options': 'SAMEORIGIN',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  const { files } = runtime.generateDocs();
  const guidance = browserStorage
    ? `# Interactive app

Write a single .artifact.tsx file, not HTML, Markdown, a package or a sidecar. It opens directly. Use named imports only from react, @artifacts/options, @artifacts/ui, @artifacts/theme and @artifact/browser. No external CSS, SVG, icons, network, files, identity or host actions. Use React state for temporary UI.

${files['browser.md']}
`
    : storage
      ? `# Interactive app preview

Write a single .artifact.tsx file, not HTML, a package, or a Markdown code fence. Use named imports only from react, @artifacts/options, @artifacts/ui, @artifacts/theme and, if persistence is needed, @artifacts/kv. No external CSS, SVG or icons. Never request identity, file or network access. Prefer React state for temporary UI. No sidecar file.

## Optional storage

Only if the user needs persistence: use @artifacts/kv. Explain that they must save the source and choose Run with storage. An ordinary Run grants no storage. A normal key like meals is private to this account and app. For data the user wants shared between their own artifacts, use the SAME exact key and JSON shape in each app. Declare each shared key in a separate leading line comment before any imports, e.g.:

// @global global.shoppingList
import { useKV } from '@artifacts/kv';

This requests access, not permission. The person must approve each shared key for each run. Never list or guess keys. At most 8 shared keys. Keys are 1-64 ASCII letters, digits, underscores, dots or dashes; start each key and the suffix after global. with a letter or digit. Use at most 8192 UTF-8 bytes of JSON per value. No secrets. Only save in response to a deliberate user action.

Inside a component: const [items, save, {loading, saving, error}] = useKV('meals', []); wait until loaded, handle errors and disable repeated saves. await save(nextArray) returns a boolean. For manual refresh across apps use named import { kv }: await kv.get('global.shoppingList') returns a parsed value or undefined; await kv.set(key, value) and await kv.delete(key) reject on failure. Check the shape of shared data. No live subscription or atomic read-modify-write. Never overwrite existing items with defaults on load.

`
      : `# Self-contained app preview\n\nWrite a single .artifact.tsx source file, not HTML, a package, or a Markdown code fence. The person explicitly runs the visible source. Use React state for temporary interactions. Do not claim that app data persists. No identity, files, network, saved data, or host actions are granted. No access declaration or sidecar file. Import only from react, @artifacts/options, @artifacts/ui and @artifacts/theme. No external CSS, SVG or icons.\n\n`;
  return Object.freeze({
    'runner.html': html,
    'parent.mjs': parent,
    'runner.mjs': runner,
    'runtime.mjs': built.source,
    'compiler.js': compiler,
    'headers.json': JSON.stringify(headers, null, 2) + '\n',
    'builder.md': guidance + ['start.md', 'ui.md', 'components.md', 'options.md'].map((key) => files[key]).join('\n'),
    'artifacts.d.ts': runtime.generateTypes(),
  });
}
