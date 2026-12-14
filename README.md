# Side Labs

A private npm workspaces monorepo for reusable web libraries and their standalone demos.

| Path | Role |
| --- | --- |
| [`packages/annotate/`](packages/annotate/) | `@side-labs/annotate` PDF viewer, text highlights, box anchors, handwriting and optional React bindings. |
| [`apps/annotate-demo/`](apps/annotate-demo/) | React demo with in-memory notes and an optional SQLite preview. |
| [`packages/block-editor/`](packages/block-editor/) | `@side-labs/block-editor`: editor, portable document API, optional media and interchange. |
| [`apps/block-editor-demo/`](apps/block-editor-demo/) | Private local demo consuming the package’s public exports. Not an npm workspace package. |
| [`tests/`](tests/) | Node format tests, Chromium demo and independent host tests. |
| [`scripts/`](scripts/) | Measurement, isolated architecture comparison and owner-only preview. |

Use the root npm lockfile for workspace packages. Add another reusable library as a private package under `packages/<name>`; keep product apps and demos separate under `apps/`. See [AGENTS.md](AGENTS.md) for repository conventions.

## Quick start

From the repository root with Node 24

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:4173** and see the [demo guide](apps/block-editor-demo/README.md). The dev server binds only to loopback.

## Annotate package

[`@side-labs/annotate`](packages/annotate/README.md) exports a DOM viewer, optional React bindings, a pressure-sensitive ink layer and a stylesheet. The [demo](apps/annotate-demo/README.md) owns the toolbar, history, conversations, PDF export and storage adapters. [Download Annotate 0.2.0](https://github.com/aryan-mann/side-labs/releases/tag/annotate-v0.2.0) or build it locally.

```sh
npm run dev:annotate        # http://127.0.0.1:4180
npm run pack:annotate       # Build a private tarball in release/
```

## Block editor package

The npm workspace package **`@side-labs/block-editor`** is under `packages/block-editor`, builds to `dist/`, and is private to prevent accidental publishing. See its [API quick start](packages/block-editor/README.md). The demo exercises built package exports; it does not import internal implementation files. The installable tarball is [side-labs-block-editor-0.0.1.tgz](release/side-labs-block-editor-0.0.1.tgz). From another project, run `npm install /absolute/path/to/side-labs-block-editor-0.0.1.tgz`.

To rebuild the tarball locally, `mkdir -p release && npm pack --workspace @side-labs/block-editor --pack-destination "$PWD/release" --cache ./.npm-cache`. The workspace package's `prepack` script builds its JS, TypeScript declarations and CSS automatically. No registry publication is needed.

The editor reads **v1, v2, and v3** JSON. It writes **v3** when a document contains a table, collapsible section, or columns, and otherwise writes **v2**. Earlier consumers cannot read newer versions. Markdown imports can return v1 or v2 based on the supported features used. The portable node shape is a strict subset of ProseMirror JSON. v2 adds HTTP(S) links, single-textblock quotes and callouts, flat checklists (one paragraph per item, checked boolean) and fenced code (plain, unmarked text with optional language). Visuals still use `{ "type": "visual", "attrs": { "kind": "myComponent", "props": { ... } } }`. The reader validates shape, negotiated format version, resource limits, registration and props before creating safe DOM. It does not call authoring controls or a model. Adjacent equal-mark text runs and equivalent empty fields are normalized. There are no node IDs, HTML embeds or executable content.

For host integrations: optional `selectionActions` extend the contextual menu with local callbacks, and `captureSelection()` exposes a guarded context. In that context, single-line replacement or insertion of validated blocks is one undoable transaction; stale or destroyed contexts do not write. The host owns any future asynchronous provider or review UI. No AI feature, SDK, request, or mock is included.

### Embedding this package

See the [consumer contract](CONSUMER-CONTRACT.md) for styling layers, dirty/load callbacks, component teardown, stable asset IDs and the read-only Brainhome review. The demo owns its page, theme preference, fixture images, and local persistence; none are installed by the library.

### Foundation choice

Direct ProseMirror provides the schema, editable view, DOM/selection machinery, commands, list handling, typing rules, keymaps and history in eight directly declared ProseMirror packages. Small Tiptap Core would simplify authoring extension definitions and offer a larger extension ecosystem. It would not remove the need for custom block reordering, the slash menu, the host registry, interchange validation or a renderer that can load without the editor. The editor uses Floating UI’s DOM package for shared popup anchoring and sizing; the standalone reader does not load it. Direct ProseMirror keeps the runtime smaller here and avoids an extra editor layer; the tradeoff is owning the editor interaction code and extending it ourselves. The benchmark-only Tiptap fixture is isolated from the workspace dependency graph; the matched substrate size comparison and caveats are in [VERIFICATION.md](VERIFICATION.md).

### Fidelity and safety boundaries

- **Use JSON for saves and exact document semantics.** Formatted paste uses an inert parser and rebuilds allowlisted markup; it never mounts the source HTML or fetches clipboard resources. It keeps supported text formatting, not source styling or custom blocks. HTML/URL/file drops are still blocked. Hosts can set `formattedPaste: false` for plain-text-only paste.
- **Media** is an optional registered block pack; host-provided assets are not uploaded by the library. Use same-origin assets or direct HTTPS media URLs. Cross-origin image/video URLs require an explicit Load action; video does not autoplay. Bookmark cards never fetch metadata. Arbitrary iframes/embeds aren’t supported.
- **Markdown** supports paragraphs, H1–H3, lists/nested lists with ordered starts, flat GFM checklists, bold/italic, inline code, hard breaks, untitled absolute HTTP(S) links, one-paragraph quotes and plain fenced code without metadata. Callouts, images, tables, collapsible sections, columns, indented code, raw HTML and visual blocks are unsupported. No mixing checkboxes and plain bullets in the same list, no nested/ordered checklists. Unsupported parsed features fail instead of flattening.
- **Restricted MDX** adds only a top-level, self-closing component mapped to a registered `mdxName`, with exactly one quoted `data` attribute containing percent-encoded JSON. No expressions, spreads, imports/exports, HTML, dotted names, children, inline JSX, or generic MDX evaluation. The payload is decoded, parsed as JSON and validated, never evaluated as code. The optional media registry supplies `Media`, `Video` and `Bookmark` mappings. Native tables, collapsible sections and columns are JSON-only; both interchange modes reject them rather than dropping content. For third-party MDX tooling to render the exported component, the host must supply a matching component that understands this `data` string convention; this package does not compile arbitrary MDX.
- Import fails atomically on unsupported parsed syntax or invalid data and reports diagnostics. Export reparses the generated source and refuses output that would lose semantics (e.g. extra empty paragraphs, some whitespace/mark boundaries, unrepresentable lists or breaks). Source spelling/layout is not retained. The empty document maps to one empty paragraph. See [interchange notes](packages/block-editor/src/interchange/reference.md) for examples.
- Rendering creates DOM elements and text nodes. Custom renderers/validators are trusted application code; the schema cannot make an unsafe host renderer safe. For custom HTML UI, register a host component that renders DOM from validated JSON props; the editor does not store or execute raw HTML.
- This slice omits mobile/cross-browser drag certification, drag auto-scroll, multi-block/nested-item dragging, virtualization, automatic publishing/sync, full accessibility certification, CMS/auth/database/chat and real-time collaboration. The native browser proof is Chromium only. No claim of BlockNote parity.

## Block editor Tailscale preview

To run the production demo on the host's tailnet for the host's Tailscale account only, build first (`npm run build`), then run `node scripts/tailnet-preview.mjs 8450` under an available terminal manager. It uses a dedicated HTTPS port with Tailscale Serve, not Funnel, and serves only the built demo. The launcher refuses a port already assigned to Serve or Funnel. Stop it with Ctrl+C. This host-only helper is not part of the npm tarball.

## Verify locally

```sh
npm run check
npm test
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium --only-shell  # first browser setup
npm run test:browser                     # BLE_TEST_PORT=4194 if 4174 is busy
npm run measure
```

See [VERIFICATION.md](VERIFICATION.md) for the test coverage, production footprint, and large-post benchmark protocol and results.
