# @side-labs/artifacts

> **Let your agents communicate with more than just text.**
>
> `@side-labs/artifacts` is an app runtime your agents can understand and you can extend. Give it superpowers like key-value storage, libraries or your own APIs. Your agents can discover those capabilities through an automatically generated guide. You can host the runner on your own infrastructure.

[![Cabin weekend: five guests split an $840 cabin and each spend $30 on groceries. At $198 per person, the trip is $22 under budget.](../../docs/images/artifacts.png)](examples/Cabin.artifact.tsx)

## App code

*“What if a fifth friend joins?”* Tap **+** and the cost drops from \$240 to \$198 each. Reopen the calculator and it remembers all five guests. No follow-up prompt needed.

```tsx
import { useKV } from '@artifacts/kv';

const cabin = 840;
const groceries = 30;

export default function Cabin() {
  const [guests, save, { loading, saving, error }] = useKV('guests', 4);
  if (loading) return <p>Loading…</p>;
  if (error) return <p>Storage unavailable. Reopen to retry.</p>;

  const share = cabin / guests;
  return (
    <Bill guests={guests} share={share} each={share + groceries}
      onChange={save} saving={saving} />
  );
}
```

The [full component](examples/Cabin.artifact.tsx) includes `Bill`, the **−** and **+** controls and the lake illustration. The app calls `useKV` without knowing where the data lives.

## Runtime config

The host adds local storage. The same configuration generates the guide that tells the agent how to import `useKV`, call it and request access.

```js
import { readFile, writeFile } from 'node:fs/promises';
import { AppRuntime, LocalDBKeyValueStorage } from '@side-labs/artifacts';

const runtime = AppRuntime({ plugins: [LocalDBKeyValueStorage()] });
const guide = runtime.generateDocs({ mode: 'single' }).files['index.md'];
```

In a live integration, give `guide` to your agent and expect one TSX component back. The [offline example](examples/cabin.mjs) reads the saved component instead. It builds the app and exports a self-contained HTML file:

```js
const source = await readFile(new URL('./Cabin.artifact.tsx', import.meta.url), 'utf8');
const app = runtime.buildArtifact({
  source,
  requires: { kv: { scope: 'shared', writers: 'all' } },
});

// The host independently approves local writes for this demo, not arbitrary agent requests.
const html = await runtime.exportHTML(app, {
  artifactId: 'cabin',
  grants: { kv: { scope: 'shared', writers: 'all' } },
});

await writeFile(new URL('../dist/cabin-guide.md', import.meta.url), guide);
await writeFile(new URL('../dist/cabin.html', import.meta.url), html);
```

`requires` describes what the app asks for. `grants` is the host’s independent decision. Here, `shared` means the same local store for this artifact in this browser, not a shared database across devices.

## Try the cabin calculator

From the Side Labs root with Node.js 24 and pnpm 12.17.0:

```sh
pnpm install --frozen-lockfile
pnpm --filter @side-labs/artifacts run example
```

Open `packages/artifacts/dist/cabin.html` in Chromium. Add a guest, then reload to see the saved count. Open `dist/cabin-guide.md` in the same package to see what the agent gets. No model, API key or web server required.

## Give your runtime superpowers

- **Libraries and plugins.** Pin a library in `libraries` or expose a method with `definePlugin`. Regenerate the guide and it includes the new capabilities.
- **Agent discovery.** On your MCP server, call `registerBuilderResources(server, runtime)` from `@side-labs/artifacts`. Agents can discover the guide, manifest and TypeScript declarations starting at `artifact-docs://runtime/index.md`.
- **Your infrastructure.** To use your database instead of local storage, configure `HostKeyValueStorage()` and provide a `hostKV` callback when you mount the app. The TSX stays the same. Server callbacks require a hosted runtime, not a standalone HTML export.

## Embed a preview

[Serve the runner on your own site](docs/embedding.md#embed-a-preview) or [configure a custom host](docs/embedding.md#custom-hosts). Generated code runs in an isolated worker. Keep credentials in trusted handlers.

To [configure a running preview](docs/options.md), import `useOptions` from `@artifacts/options` in the TSX. The host can select a named component, replace its props and option values without resetting React state, and inspect or highlight rendered elements. These controls require no storage or identity grants.

## Choose where data lives

[Compare storage options](docs/embedding.md#choose-where-data-lives) for temporary state, encrypted browser storage and a host-managed backend. The local demo above uses `@artifacts/kv`, not the separate encrypted `@artifact/browser` adapter.

### Try the counter

The same command builds `packages/artifacts/dist/counter.html` from this [six-line example](examples/Counter.artifact.tsx):

```tsx
import { useState } from 'react';

export default function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>Count: {count}</button>;
}
```

Reloading resets the count. For a version that survives reopening, see [browser storage](docs/embedding.md#a-counter-that-remembers-its-value).

## Local checks

From the repository root after the frozen install:

```sh
pnpm --filter @side-labs/artifacts run check
pnpm --filter @side-labs/artifacts test
PLAYWRIGHT_BROWSERS_PATH=0 pnpm exec playwright install chromium --only-shell
PLAYWRIGHT_BROWSERS_PATH=0 pnpm --filter @side-labs/artifacts run test:browser
```

`check` also builds the browser-storage runner in `packages/artifacts/dist/runner-browser/`. The package archive contains the runtime entries, not generated host assets, demo HTML, tests or app data. Browser tests cover Chromium only. This experimental renderer is not a production security guarantee.
