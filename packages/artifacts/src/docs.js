import { extensionPage } from './link.js';
import { check, freeze } from './contract.js';
import { tags, events, styleProps, boolProps, stringProps, inputTypes } from './presentation.js';

function describe(config) {
  const chapters = new Map();
  const chapter = (id, title, body) => chapters.set(id, { title, body: `# ${title}\n\n${body.trim()}\n` });
  chapter(
    'start',
    'Write an artifact',
    `Return one TSX module with a default-exported function component. No setup or network calls. Types are stripped, not type-checked. Limit: 32,768 characters.\n
\`\`\`tsx
import { useState } from 'react';
import { theme } from '@artifacts/theme';

export default function Counter() {
  const [n, setN] = useState(0);
  return <button style={{ color: theme.accent }} onClick={() => setN(n + 1)}>Count: {n}</button>;
}
\`\`\`

Only use the static imports listed for this target. No dynamic imports, DOM, cookies, storage APIs, fetch, arbitrary HTML, window or navigation. Use the SDK instead. Don't use secrets. Render a waiting state and handle failed SDK calls. All capability requests are bounded (16 in flight, 64 per second).`,
  );
  chapter(
    'ui',
    'Renderer and theme',
    `This is a restricted React renderer, not React DOM. Unsupported elements stop rendering. Avoid refs. Up to 500 nodes, 24 levels deep.\n
- Elements: ${[...tags].join(', ')}.
- String props: ${[...stringProps].join(', ')}. Boolean props: ${[...boolProps].join(', ')}.
- For inspection, mark a target with data-designId (128 characters) or data-designTitle (200), also spelled data-design-id and data-design-title. The nearest marked ancestor wins; otherwise the smallest hit wins. These are labels, not DOM attributes.
- Inputs: ${[...inputTypes].join(', ')}. Use value and onChange for controlled inputs. Set button type="submit" explicitly for forms, which are simulated.
- Events: ${events.map((k) => 'on' + k[0].toUpperCase() + k.slice(1)).join(', ')}. Read event.target.value or event.target.checked.
- Inline style keys: ${[...styleProps].join(', ')}. No URLs.
- Import { theme } from '@artifacts/theme'. Theme tokens: ${JSON.stringify(config.theme)}.`,
  );
  chapter(
    'libraries',
    'Available libraries',
    `React, @artifacts/theme, @artifacts/options and @artifacts/ui are built in. Other @artifacts/* modules require grants. @artifact/sdk is a compatibility alias for legacy apps. Use static imports by exact name. All extras are bundled inside the isolated worker; do not load scripts.\n\n${config.libraries.map((l) => `- ${l.name} @ ${l.version} (${l.type}) — ${l.description || 'No extra usage notes.'}`).join('\n') || 'No extra libraries are installed.'}`,
  );
  chapter(
    'access',
    'Declare requirements',
    `Alongside TSX, declare the minimum access your app needs. These are requests, not grants. An embedding host must separately approve the exact requirements. Omit unused features. Do not accept an artifact ID, profile, or storage path from the component.\n\n${config.plugins.length ? 'Available declaration fields:' : 'No plugins enabled. Use an empty object.'}
${config.plugins.map((p) => (p.kind === 'browserStorage' ? '- browserStorage: true — request private browser persistence for this app.' : p.kind === 'identity' ? '- identity: true — request the current identity.' : p.kind === 'kv' ? '- kv: { scope: "shared", writers: "all" } or use a list of allowed IDs (empty means view only). Personal scope needs identity.' : p.kind === 'extension' ? `- methods: { "${p.name}": ${JSON.stringify(Object.keys(p.methods))} } — request only those you need.` : `- Include "${p.name}" in actions (array) for this read adapter.`)).join('\n')}

A user opening a different artifact or environment gets a separate scope. A personal KV partition does not make database, files, counters or events personal. Check the plugin description. An exported package carries requirements, not a session, data or credentials. If a target cannot meet a requirement, explain the gap rather than silently changing behavior.`,
  );
  chapter(
    'components',
    'UI kit',
    `Use named imports from @artifacts/ui: Card, Button and Input. These use the restricted renderer, not DOM refs. useTheme() and theme from @artifacts/theme provide ink, background and accent tokens.`,
  );
  chapter(
    'options',
    'Configurable components',
    `Use one named useOptions hook in the root component. It needs no grant. The host can supply props and replace option values while React state stays live. Use plain defaults, six-digit hex colors, numeric bounds with an optional positive step, or a list of strings (first is the default).

\`\`\`tsx
import { useOptions } from '@artifacts/options';
export default function Notes() {
  const { title, show, accent, size, variant } = useOptions({
    title: 'Notes', show: true, accent: '#FFCC66',
    size: { value: 48, min: 20, max: 90, step: 1 }, variant: ['Quiet', 'Bright'],
  });
  return show ? <h1 style={{ color: accent, fontSize: size }}>{title} · {variant}</h1> : null;
}
\`\`\`

TypeScript infers the current values (including the union of inline choices), or specify the result shape: \`useOptions<{ title: string }>({ title: 'Notes' })\`. Keep schemas stable. Options and props are visible data, never secrets or grants.`,
  );
  chapter(
    'limitations',
    'Limits and recovery',
    `Never ask for a host secret. No network, URLs, imports outside the contract, raw DB queries, persistent globals or window access. Catch rejected calls, disable writes while loading, preserve input on failure, and distinguish an absent value from null. Never assume concurrent updates are atomic. Do not start writes in render. A missing grant is a host decision, not a cue to retry or substitute a different store.`,
  );
  if (config.plugins.some((p) => p.kind === 'kv'))
    chapter(
      'example-kv',
      'Example: persistent preference',
      `Request kv: {scope: "shared", writers: "all"}. Change to personal scope with identity for private preferences.

\`\`\`tsx
import { useKV } from '@artifacts/kv';
import { Button } from '@artifacts/ui';
export default function Preference() {
  const [quiet, save, state] = useKV('quiet', false);
  return <Button disabled={state.loading || state.saving} onClick={() => save(!quiet)}>
    {state.error || (quiet ? 'Turn sound on' : 'Mute')}
  </Button>;
}
\`\`\``,
    );
  if (config.plugins.some((p) => p.kind === 'identity'))
    chapter(
      'example-identity',
      'Example: greeting',
      `Request identity: true. This is presentation, not server authorization.

\`\`\`tsx
import { useIdentity } from '@artifacts/identity';
export default function Hello() {
  const user = useIdentity();
  return <p>{user ? 'Hello, ' + user.name : 'Opening…'}</p>;
}
\`\`\``,
    );
  for (const p of config.plugins) {
    if (p.kind === 'extension') chapter(`plugin-${p.name}`, `@artifacts/${p.name}`, extensionPage(p));
    if (p.kind === 'identity' && p.provider === 'host')
      chapter(
        'identity',
        'Host identity',
        `Import { identity, useIdentity } from '@artifacts/identity'. useIdentity() returns null while loading. With an identity grant, await identity() returns { id: string, name: string, demo: false }. Supplied by the embedding host. Never ask for tokens or credentials. Remote authorizations must be checked by the backing service.`,
      );
    if (p.kind === 'identity' && p.provider === 'demo')
      chapter(
        'identity',
        'Demo identity',
        `Import { identity, useIdentity } from '@artifacts/identity'. useIdentity() returns null while loading. With an identity grant, await identity() returns { id: string, name: string, demo: true }. Demo IDs: ${p.profiles.map((v) => v.id).join(', ')}. These are switchable profiles, not real authentication. A UI visibility check is not access control.`,
      );
    if (p.kind === 'browserStorage')
      chapter(
        'browser',
        'Optional local persistence',
        `Use only for saved state. Data stays in this browser profile for this account and app; no cross-device sync, other apps, secrets or backups. Clearing site data or browser eviction removes it. No raw localStorage or IndexedDB.

\`\`\`tsx
import { useBrowserStorage } from '@artifact/browser';
export default function Counter() {
  const [count, save, {loading, saving, error}] = useBrowserStorage('count', 0);
  if (loading) return <p>Loading…</p>;
  if (error) return <p>Storage unavailable. Reopen to retry.</p>;
  return <button disabled={saving} onClick={() => save(count + 1)}>Count: {count}</button>;
}
\`\`\`

Inside components use useBrowserStorage(key, initial); await save(nextValue) returns a boolean, not a React setter. Or import { storage } from '@artifact/browser': await storage.get(key) returns parsed JSON or undefined when missing; await storage.set(key, value) and await storage.delete(key) resolve to null on success. Catch failures. Check the loaded shape, wait for reads, keep drafts on failure, and save on deliberate changes only. Never write defaults on load. No transactions, notifications, or automatic merging across tabs.

Up to ${p.maxKeys} keys per app and ${p.maxValue} UTF-8 bytes of JSON per value. Keys: 1–64 ASCII letters, digits, dots, underscores or dashes; start alphanumeric. No global.* keys.`,
      );
    if (p.kind === 'kv')
      chapter(
        'kv',
        p.provider === 'callback'
          ? 'Host-managed key-value storage'
          : p.provider === 'cloudflare'
            ? 'Cloudflare Workers KV'
            : 'Local key-value storage',
        `Import { kv, useKV } from '@artifacts/kv'. Only for granted apps. useKV(key, initial) returns [value, save, {loading, saving, error}]. Wait until loaded; save(next) resolves to a boolean. No atomic read-modify-write.\n
- await kv.get('draft') returns the parsed JSON value or undefined when missing.
- await kv.set('draft', { title: 'Hello' }) saves a JSON value. Do not pass undefined or cycles.
- await kv.delete('draft') removes the value.

Keys: 1–64 ASCII letters, digits, dots, underscores or dashes, first character alphanumeric. ${p.maxValue} JSON ${p.provider === 'callback' ? 'UTF-8 bytes' : 'characters'} per value. ${p.provider === 'callback' ? 'The host binds ordinary keys to this app. Exact global.* keys require separate approval before sharing between apps.' : p.provider === 'cloudflare' ? 'Workers KV is eventually consistent; results can be stale across locations. Subject to provider quotas. Avoid frequently overwritten keys and coordinated counters.' : `Up to ${p.maxKeys} keys per scope. Shared means across profiles in this browser, not devices.`} The host checks writers for both set and delete. Handle rejection. No transactions or subscriptions. Writes during startup wait for the first render.`,
      );
    if (p.kind === 'action')
      chapter(
        `read-${p.name}`,
        `Read: ${p.name}`,
        `${p.description}\n\nImport { read } from '@artifact/sdk'. Call await read('${p.name}', args). Exact argument fields and types: ${JSON.stringify(p.parameters)}. Arguments must be at most 2,048 JSON characters; results at most 8,192. Call only if granted. The call waits for the first render. This read-only host adapter may be unavailable; handle rejection.`,
      );
  }
  return chapters;
}
export function generateDocs(config, { mode = 'split' } = {}) {
  check(['single', 'split'].includes(mode), 'Unknown documentation mode.');
  const chapters = describe(config);
  const files = {};
  const intro =
    '# Artifact builder guide\n\nTarget: artifact/1. Use only configured features and per-app grants.\n\n';
  files['index.md'] =
    mode === 'split'
      ? intro + [...chapters].map(([id, p]) => `- [${p.title}](./${id}.md)`).join('\n') + '\n'
      : intro + [...chapters.values()].map((p) => p.body).join('\n');
  if (mode === 'split') for (const [id, p] of chapters) files[`${id}.md`] = p.body;
  return freeze({
    files,
    serve(path = 'index.md') {
      if (typeof path !== 'string' || !Object.hasOwn(files, path))
        return new Response('Not found', { status: 404 });
      return new Response(files[path], {
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    },
  });
}
