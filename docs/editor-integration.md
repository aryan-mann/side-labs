# Integrating the block editor

## Ownership

| Concern | Editor library | Host application |
|---|---|---|
| Authoring | Schema, validation, transactions, undo/redo, keyboard and pointer behavior, safe paste, default affordances. | When and where editing happens, app toolbar/dialog components, labels, permissions, save status and error/retry UI. |
| Styling | Essential interaction geometry, optional shared document styles, optional default chrome and media styles. | Font, overall writing frame and insets, light/dark preference, design token values, custom component styling. |
| Media | Portable media items (exactly one of `src` or `assetId`), ordering, alt/caption, layout switching, validation, fallback UI. | File selection and consent, uploads, storage and IDs, ACLs, signed URL mint/revocation, MIME/size policy, account-aware cache. No app service in the library. |
| Persistence | Versioned JSON, validation and checked conversion, edit vs load events, snapshot and selection APIs. | Entity schema, document identity, autosave queue/debounce, final flush, revisions/conflicts, migrations, indexing, publishing and export UX. |
| Custom blocks | Registry, runtime validation, separate render/authoring hooks, scoped lifetimes and undoable Apply. | Trusted component code and DOM rendering, its framework adapter/styles, config semantics/migrations, provider/account binding and error policy. |

## Integration

- Install the `release/side-labs-block-editor-0.0.1.tgz` in a local consumer; pin the actual archive build, not just the unchanged `0.0.1` version. No published package or framework peers. `@side-labs/block-editor/document` and `/interchange` can validate or convert data server-side. DOM creation is client-side; use a mount ref/effect and tear it down. The library does not provide SSR HTML strings.
- Start with `/style.css` (all three layers). For a reader use `/content.css` alone. For host-owned chrome use `/content.css` + `/editor.css` and omit `/theme.css`; `ui: false` or individual flags turns off built-in controls. `/media.css` is opt-in with the media pack. Floating UI assumes the normal editor subtree; review constrained/scrolling host panels before substituting default chrome in a modal.
- `onDocumentChange({ source, getDocument })` reports `edit` for content/history actions, `load` for `setDocument`, and nothing for caret motion or implicit creation. Defer JSON serialization to the host's debounce/flush. A callback's snapshot refers to that event's immutable document, not the latest editor state. `getSelectionState()`/`onSelectionChange` let the host render formatting and history status without a JSON copy. Positions are ephemeral, not stable IDs. Key the host adapter by account and record, capture the old draft for that record before unmount, and destroy; don't reset the editor on each save acknowledgement.
- `render(props, dom, { mode, signal })` returns DOM. `inspect` and `quickEdit` are editor-only and provide validated Apply; a stale or closed inspector cannot write. Listen for abort to unmount host components and cancel async work. The envelope is versioned and stores only the kind and validated JSON config. Put a config version in props when needed and handle older configs in the host validator or migration; validation rejects unknown kinds. The library neither stores rendered HTML nor evaluates user markup. Plain `renderDocument()` is convenient for synchronous DOM; use `mountDocument()` + `destroy()` or an explicit render signal for live components. `holdOpen()` is available for an inspector's external picker; it does not bypass unmount, document-replacement or explicit close.
- For private media register `createMediaRegistry({ allowURLSources: false, pickAsset, resolveAsset })`. Pickers explicitly invoked by an author may select/upload, then return only an ID plus optional default alt text. `resolveAsset` receives that ID, kind, render mode and signal. A same-origin endpoint, HTTPS display URL, or same-origin blob URL can be returned; none is written back to props. If authenticated bytes are needed, the host can create an object URL and revoke it on abort. Matching CSP is a host decision. Use no public publishing access for private draft assets. With default URL support, raw third-party HTTPS media needs a Load click; no bookmark metadata is fetched.
- Persist the JSON envelope, not DOM, ProseMirror offsets or resolved media URLs. Readers accept v1–v3, and the editor emits v3 only for native table/toggle/columns. A shared registry definition is part of interpreting custom kinds. Unknown kinds and unsupported interchange fail explicitly. The stored toggle `open` is its author-selected initial reader state; readers' toggle and carousel navigation are local view state. Neither is a save event. A Markdown file is a different format, not just a different filename for the JSON. Neither interchange mode round-trips native table, toggle or columns today; restricted MDX can handle registered media props if hosts agree on the codec.

## Handling an existing document store

1. **Check compatibility.** Round-trip representative documents through the adapter. Compare marks, attributes and custom blocks as well as text. Preserve the original when a conversion cannot represent everything.
2. **Bind saves to a document.** Capture the document ID, revision and edit generation with each save. Open A, switch to B and then return to A while the first save is still pending. Its acknowledgement must never mark a newer edit as saved or replace B.
3. **Separate loads from edits.** Schedule persistence for `source === "edit"`. Capture the final snapshot before destroying the editor. Use the standalone reader for read-only surfaces.
4. **Test access changes.** Exercise denied and expired asset reads, account switches, and teardown during a pending load. Recheck access when refreshing temporary URLs.

## Format boundaries

The reader accepts v1–v3 JSON. The editor emits v3 for native tables, collapsible sections and columns, and v2 otherwise. Save the JSON envelope for full fidelity. See the [interchange reference](../packages/block-editor/src/interchange/reference.md) for the supported Markdown and restricted MDX syntax.

Formatted paste rebuilds supported markup without mounting the original HTML. Set `formattedPaste: false` to accept plain text only. Media blocks require an explicit load action for cross-origin images and videos. Bookmarks do not fetch metadata.

For a production build of the editor demo on an owner-only tailnet, run `pnpm run build` followed by `node scripts/tailnet-preview.mjs 8450` from the repository root. Choose an unused HTTPS port. Stop the preview with Ctrl+C.
