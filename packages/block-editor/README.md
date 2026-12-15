# @side-labs/block-editor

An ESM, framework-free WYSIWYG editor for paragraphs, headings, lists, checklists, quotes, callouts, code, links, tables, collapsible sections, columns, and registered visual blocks. Install the [release archive](https://github.com/aryan-mann/side-labs/releases/tag/block-editor-v0.0.1) or build from the workspace. The [integration guide](https://github.com/aryan-mann/side-labs/blob/main/docs/editor-integration.md) covers styling, autosave and asset handling.

[Try the block editor in your browser](https://aryan-mann.github.io/side-labs/#block-editor) · [Download 0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/block-editor-v0.0.1)

```sh
pnpm add /path/to/side-labs-block-editor-0.0.1.tgz
```

```ts
import { createBlockEditor } from '@side-labs/block-editor';
import { renderDocument } from '@side-labs/block-editor/document';
import '@side-labs/block-editor/style.css';

const editor = createBlockEditor(document.querySelector<HTMLElement>('#editor')!);
const savedJson = JSON.stringify(editor.getDocument());
editor.setDocument(JSON.parse(savedJson));
document.querySelector('#snapshot')!.append(renderDocument(JSON.parse(savedJson)));
// On unmount: editor.destroy();
```

- Main entry: editor lifecycle, commands, history, reordering, outline navigation and snippet capture/insertion. `setDocument` accepts v1/v2/v3, validates and resets selection/history; `getDocument` writes v3 for tables, collapsible sections or columns and v2 for other documents. `onDocumentChange({ source, getDocument })` distinguishes edits (including history/visual settings) from explicit loads. Snapshot only when the host is ready to save. `getSelectionState()` and `onSelectionChange` supply a host toolbar without serializing the document. The older `onChange` and `onStateChange` callbacks also fire on `setDocument`.
- `selectionActions` adds host controls to the floating toolbar. The `SelectionContext` can read selected text, replace it with a single plain text line, or insert validated blocks below it. Contexts refuse writes if intervening edits invalidate the snapshot. Applied edits are undoable as one step. No AI code or provider integration is included.
- `/document`: versioned JSON validation and safe DOM rendering, without ProseMirror or the interchange libraries. It accepts an explicit DOM `Document` (a browser or DOM implementation is required for rendering).
- `/interchange`: optional checked Markdown and restricted MDX adapter, with text diagnostics. Native tables, collapsible sections, and columns are JSON-only; export fails rather than dropping them.
- `/media` and `/media.css`: optional registered media, direct video, and bookmark cards. Pass `mediaRegistry` to both `createBlockEditor` and `renderDocument`, or merge it with your other registered blocks. This does not load uploads, fetch bookmark metadata, or embed arbitrary pages.
- `formattedPaste: false` opts out of the default allowlisted formatted paste. It never mounts clipboard HTML as received; unsupported markup is stripped or falls back to plain text. File and URL drops are not enabled.
- `/style.css`: editor affordances and basic document typography. The built-in palette follows the host’s CSS `color-scheme` using `light-dark()` (current Chromium, Safari and Firefox). Set `color-scheme: light`, `dark`, or `light dark` on an ancestor for Light, Dark, or System, respectively. The host owns the theme picker, persistence, page background, body text, and registered visual block styles. Use `/content.css` alone for a reader; a custom-themed editor can import `/content.css` and `/editor.css` without `/theme.css`. `/style.css` is all three. Set `ui: false` (or individual `slashMenu`, `selectionToolbar`, `blockHandle`, `visualControls` flags) to suppress built-in affordances. Override `--ble-accent`, `--ble-line`, `--ble-background`, `--ble-popup-foreground`, `--ble-hover`, `--ble-muted`, `--ble-popup-radius`, `--ble-control-radius`, `--ble-focus-ring`, and geometry tokens such as `--ble-editor-inline` on the host wrapper.

`registry` is a trusted host-side map of typed visual kinds. Each kind supplies a `label`, JSON `defaults`, a `validate` function, and a `render` function (plus optional `mdxName`). The editor stores the registered kind and validated JSON props in its versioned document envelope, not the component code or rendered markup. A host that evolves a component's config can put a version field in its props and validate/migrate supported versions in its registry; unregistered kinds and invalid configs are rejected. Generic HTML UI is supplied by the host renderer, not by pasting or storing executable HTML. Renderers and validators are host code, not user-supplied strings; keep them deterministic, use safe DOM APIs, and never pass props to arbitrary HTML, script, or unsafe URL sinks.

A visual spec may supply an optional `inspect(props, { dom, apply, close })` callback. The embedding app owns those DOM controls, labels and layout. The library provides the anchored, viewport-aware popup shell and wires Apply and Close. `apply(proposedProps)` validates before replacing the block’s props as one undoable action; it throws if the props are invalid or the block document changed. The read-only entry never invokes `inspect`. Visual render, inspector and quick-edit contexts include an `AbortSignal` for framework unmount and async cancellation. For a reader with async or mounted components, use `mountDocument()` and call `destroy()` or pass an app-owned signal to `renderDocument()`. `holdOpen()` temporarily suspends outside-click dismissal while an inspector opens a host-owned picker; release it in `finally`.

An optional `quickEdit(props, { dom, apply })` callback supplies inline editor-only controls. Its `apply` validates and records an undoable change. The supplied media block uses this to change layout without replacing the collection.

```ts
import { mediaRegistry } from '@side-labs/block-editor/media';
import '@side-labs/block-editor/media.css';

const registry = { ...mediaRegistry }; // Add host registrations here.
const editorWithMedia = createBlockEditor(mount, { registry });
snapshotMount.append(renderDocument(editorWithMedia.getDocument(), { registry }));
```

- `media`: `{ layout: 'image' | 'gallery' | 'masonry' | 'slideshow' | 'carousel', items: [({ src } | { assetId }) & { alt, caption }] }`. The same ordered collection is used by all five presentations.
- `video`: `({ src } | { assetId }) & { caption? }`, with native controls and no autoplay. `bookmark`: `{ url, label?, description? }`, with no preview fetch.
- Use host-owned root-relative asset paths (the host should not redirect these to third parties) or direct HTTPS URLs. Cross-origin image/video URLs are gated on an explicit **Load** action. The host owns asset storage, CSP, and permissions. **Restricted MDX** can round-trip registered `Media`, `Video`, and `Bookmark` blocks as inert JSON props when the document otherwise fits its supported subset.

For private assets, use `createMediaRegistry({ allowURLSources: false, pickAsset, resolveAsset })`. The optional picker runs only on user action and returns a durable `{ assetId, alt? }`. The resolver receives `{ assetId, kind }` and `{ mode, signal }`, and returns `null` or a safe display URL (or a promise). Only the ID is saved. The host owns authentication, preview lifetimes, revocation of object URLs on abort, and CSP for permitted asset origins or `blob:`. A validated `blob:` URL is accepted from a resolver for the current origin, not from stored JSON. Key/recreate the editor by account/document identity; do not call `setDocument` after every autosave acknowledgement.

The **ESM** package has no framework peer dependencies. Importing modules, validating JSON or using interchange is safe without a DOM. Create the editor and browser renderers only once a DOM exists (React effect or Svelte `onMount`); call `destroy()` on unmount. There is no built-in HTML-string SSR or framework hydration adapter.
