# Embedding Artifacts

[App and runtime example](../README.md) · [Storage options](#choose-where-data-lives) · [Custom hosts](#custom-hosts)

## Embed a preview

For a ready-made preview, build the **runner** once and serve it on your own site. It accepts TSX as text and supports the [storage options below](#choose-where-data-lives). For custom libraries and plugins, use [AppRuntime](#custom-hosts) instead.

### 1. Install in your host project

Run `pnpm run pack:artifacts` from the Side Labs root. Install the resulting archive in your project (adjust the path):

```sh
pnpm add ../side-labs/release/side-labs-artifacts-0.0.1.tgz
```

### 2. Build and serve the runner

Run this **in Node at build time**, not in the browser or on each request:

```js
import { buildRunner } from '@side-labs/artifacts/runner';

const files = await buildRunner();
```

`files` maps filenames to strings. [Write them to disk](../examples/build-runner.mjs) and use outputs from the same build:

| Output | What to do with it |
| --- | --- |
| `parent.mjs`, `runner.html`, `runner.mjs`, `runtime.mjs`, `compiler.js` | Serve unchanged under `/artifact-runner/` on the host's origin. Use a JavaScript MIME type for the scripts. |
| `headers.json` | Parse it and apply those HTTP headers to **`runner.html` only**. Don't add a second Content Security Policy, redirect to your app shell or inject scripts. |
| `builder.md` | Give this guide to the person or model writing TSX. It describes the imports, elements, styles and limits for this build. |
| `artifacts.d.ts` | Use these declarations in your editor or TypeScript checks. The compiler strips types; it does not type-check them. |

Reserve the route for trusted files. Never serve user uploads there. The runner creates a sandboxed frame with an opaque origin for the worker.

### 3. Open an app in the browser

Attach a container with a nonzero height, for example `<div id="preview" style="height: 400px"></div>`. In your host's browser module:

```js
import { runPreview } from '/artifact-runner/parent.mjs';

export function openPreview(source) {
  const container = document.querySelector('#preview');
  container.replaceChildren();
  const session = runPreview(container, {
    source,
    onError(message) { container.textContent = message; },
  });
  return () => session.dispose();
}
```

Call `const close = openPreview(source)` in a visible tab. Call `close()` on pane close, navigation or account change. Hiding the tab stops the preview. Start a new run when returning.

Default-export a function unless the host selects a named export. Keep TSX under 32,768 UTF-16 code units. Use named imports from `react`, `@artifacts/options`, `@artifacts/ui` and `@artifacts/theme`. These resolve inside the runner. The restricted renderer doesn't support arbitrary HTML, DOM APIs or npm imports.

To select a named export, adjust props and options without remounting, or inspect rendered elements, see [Configure a running preview](options.md).

## Choose where data lives

**Building support for storage does not grant access.** The host must also supply the matching option on each authorized run.

| Desired behavior | Build with | Pass to `runPreview` alongside `source` | Use inside TSX |
| --- | --- | --- | --- |
| Reset on close | `buildRunner()` | Nothing else | `useState` from `react` |
| Remember in this browser | `buildRunner({ browserStorage: true })` | `browserKey` | `useBrowserStorage` from `@artifact/browser` |
| Save through your backend | `buildRunner({ storage: true })` | `kv` callback | `useKV` from `@artifacts/kv` |

Choose **one** storage target per build. Use its matching `builder.md`. Without a binding, the app cannot import that storage module.

### A counter that remembers its value

With the browser target and an authorized `browserKey`, the [basic counter](../examples/Counter.artifact.tsx) can remember its value:

```tsx
import { useBrowserStorage } from '@artifact/browser';

export default function Counter() {
  const [count, save, { loading, saving, error }] = useBrowserStorage('count', 0);
  if (loading) return <p>Loading…</p>;
  if (error) return <p>Storage unavailable. Reopen to retry.</p>;
  return <button disabled={saving} onClick={() => save(count + 1)}>Count: {count}</button>;
}
```

`await save(nextValue)` returns a boolean after the transaction finishes. Pass a value, not an updater function. Don't save defaults on mount. For direct access, import `storage` from `@artifact/browser`. Use `await storage.get(key)` (`undefined` if absent), `await storage.set(key, value)` or `await storage.delete(key)`. Writes resolve to `null` or reject; preserve unsaved input on failure.

**Host responsibilities:** Supply a stable base64-encoded 32-byte random or server-derived key for each account, environment and app instance. Keep it for edits and renames. Use a different key for a copy or replacement. Never derive it solely from a filename, revision or source. Keep it in the trusted parent, out of generated code, URLs, logs and browser storage.

**Limits:** The parent encrypts values in IndexedDB. Each binding allows 32 keys and 8,192 UTF-8 bytes of JSON per value. Keys are 1–64 ASCII letters, digits, dots, underscores or dashes, starting with a letter or digit. No `global.*` keys or enumeration. Data stays in this browser profile and origin. There is no sync, backup, subscription or multi-call transaction. Clearing site data, eviction or losing the key can make data unavailable. Removing the source does not erase stored ciphertext. Don't use it for secrets.

### Host-managed storage

For backend storage, bind the `kv(request, signal)` callback to the authenticated account and app on the server. Enforce authorization and limits there, and respect cancellation. Shared `global.*` keys require explicit approval of each exact name through `globalKeys` (up to eight per run). A request in the TSX is not permission. This target does not read browser-local data.

## Custom hosts

For plugins, libraries, themes or identity, use `AppRuntime` from `@side-labs/artifacts`. Call `generateDocs()` and `generateTypes()` on that runtime so the model and editor see the same options. Keep app requests (`requires` at build time) separate from host decisions (`grants` at mount time).

For example, `AppRuntime({ plugins: [BrowserStorage()] })` supports a `browserStorage` request. Grant it independently at `mount` and bind `browserStore(request, signal)` to enforce scope, quotas and cancellation. It grants no other browser APIs.

- `@side-labs/artifacts/compiler`: browser-compatible `compile` and `compilePackage`. Compilation is not authorization.
- `@side-labs/artifacts/providers`: plugins and service adapters without the Node compiler. Keep credentials in trusted handlers.
- `@side-labs/artifacts/bridge`: `createBridge`, `MAX_KEYS` and `MAX_VALUE` for low-level adapters. Prefer `mount` or the runner for frame binding, first-paint checks and cleanup.
