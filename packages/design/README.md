# @side-labs/design

A single `.artifact.tsx` file can open as one interactive component, a set of variations or a multi-page canvas. The editor handles layout, controls, inspection and source updates. The host owns file access, revision checks, saving and delivery of comments. It does not need to evaluate component code.

## Authoring

```tsx
import { useOptions } from '@artifacts/options';

export function Header({ accent }: { accent: string }) {
  const { title, size } = useOptions({
    title: 'Notes', size: { value: 48, min: 20, max: 90 },
  });
  return <h1 style={{ color: accent, fontSize: size }}>{title}</h1>;
}

export const setup = {
  options: { accent: '#33462d' },
  pages: [
    { title: 'Explorations', boards: [
      Header,
      { component: Header, title: 'Compact', width: 390, height: 844, options: { size: 32 } },
    ] },
  ],
};
```

- **One component:** default-export a function and omit `setup`. `useOptions` is optional. An edited standalone view saves local overrides to `setup.defaults`.
- **One page:** `export const setup = { boards: [Header, Menu] };`. For multiple pages use `pages` instead. Reference an `export function` or `export const` in the same file, not a string, JSX instance or imported file. Components can call other local components as usual.
- **Shared settings:** `setup.options` declares defaults using the [option shorthand](../artifacts/docs/options.md). Every instance receives current values as React props. Overrides live in `setup.values`. In a component `useOptions` declares independent editable values. A board's `options` overrides those defaults. React state is temporary; panning or editing controls preserves it, but reopening, changing pages or updating the component code can reset it.
- **Layout:** board objects take `component`, optional `id`, `title`, `x`, `y`, `width`, `height`, and `options`. Omit geometry for automatic layout. Give boards explicit unique IDs if they need stable references across reordering. The editor pins coordinates when layout changes, so untouched neighbors stay put. Up to 32 boards total, 8192 CSS pixels per dimension and 32,768 UTF-16 units of source, including setup. Each visible page uses independent preview sessions. Prefer a handful of boards per page.
- **Static config only:** use one top-level exported `const setup`, with literal properties and arrays. No computed values, spreads or decorators. This is editor metadata, not an object to reference from the component. Only the runner receives component code; metadata is parsed separately. Keep comments outside override values that the editor may rewrite.

See [Brainhome](examples/Brainhome.artifact.tsx) for two pages, reused instances, explicit and inferred option types, and interactivity. See the [renderer constraints](../artifacts/docs/embedding.md) before authoring. Design does not add arbitrary browser APIs, storage or network access to artifacts.

## Use in a host

From the workspace root run `pnpm --filter @side-labs/design... run build`. Serve **only the matched files** in `packages/design/dist/browser/` from a dedicated, trusted same-origin HTTP(S) path. Apply `headers.json` to `runner.html` only. Use correct CSS/HTML/JS MIME types, nosniff and no-store. No fallback documents, user uploads, rewrites, HMR, or third-party scripts on that path. Do not apply worker permissions to the embedding page. Keep LICENSES.txt with the assets.

Load `editor.css` once, give the container a definite width and height, and use an external module:

```js
import { mountEditor } from '/design/editor.mjs';
const editor = mountEditor(container, {
  source,
  onChange(next) { setDraft(next); },
  onPick(pick) { attachComment(pick); },
});
// editor.update(nextProps) replaces all props. Keep the latest draft as source.
// editor.dispose() before dropping the container or switching accounts.
```

Mount on a deliberate user action in a visible tab. Send only non-secret source and values. Host-controlled `picking` and `onPickingChange` can synchronize a toolbar. `revealPick` locates a saved board and highlights its saved rectangle; picks are snapshots, not live selectors. Treat labels and excerpts as untrusted text. A callback never authorizes saving or sending on its own. A revision-aware host should reject stale writes and retain the draft.

React bundlers can instead import `ArtifactEditor` from `@side-labs/design` and pass the same props plus `runPreview` from the served `parent.mjs` (load the latter as a native module at its original URL). The component imports scoped CSS. `@side-labs/design/document` also exposes `parseDocument`, `previewSource`, and `saveDocument` for non-UI integrations.

## Optional discussions

The inspector exposes Properties and Options. Source editing belongs to the host. In multi-board documents, choose **Interact** in the bottom toolbar to use all the boards in place. Switch back to Select to move and resize them. Single views are interactive by default.

In phone-sized panels, drag to pan and pinch to zoom, including while placing a comment. **Fit all** resets the view. Use **Move boards** to drag or resize boards intentionally. Tap a pin or the count in comment mode to open discussions; tap outside the sheet to return to the canvas.

Use `data-designId="new-note" data-designTitle="New note"` on a meaningful target, or the equivalent `data-design-id` and `data-design-title`. Picking a nested child targets its closest marked ancestor, otherwise the innermost hit. The label prefers the explicit title, then `tag#id`, then the tag alone. The metadata is an inspection hint, not a DOM capability or proof of identity.

`onPick` handles one-off snapshots in hosts without discussions. For durable comments, supply `discussions` and `onDiscussionChange`. The latter receives `{ type: 'create', anchor }`, `{ type: 'reply', id, body }` or `{ type: 'resolve', id, resolved }`. Persist the operation in the host, refresh `discussions` via `editor.update`, and reject on failure so the draft remains editable. `anchor.comment` is the first message. Keep IDs stable and messages in chronological order. Mark older file revisions `outdated: true` to keep their history visible without pinning them to a new layout. On desktop the comment tool opens the thread list, and only **Save comment** is offered when the host supports discussions. A host can offer its own actions on the same data outside the editor. No storage or chat service is built into the package, and discussions are never included in the design source.

## Verification

After building, run `pnpm --filter @side-labs/design test` and `PLAYWRIGHT_BROWSERS_PATH=0 pnpm --filter @side-labs/design run test:browser` with the workspace Chromium installation. The browser tests use the production assets and a synthetic origin, not an open server.
