# Annotate demo

This app consumes the [Annotate package](../../packages/annotate/README.md) through its DOM types, React binding and stylesheet. The app owns the toolbar, section picker, threads, mock replies and storage. None of those ship in the library.

## Run locally

Use Node 24. From the Side Labs root, run `npm ci` and `npm run dev:annotate`. Open [the demo](http://127.0.0.1:4180/) and choose a PDF. The development server uses the built package, so rebuild with `npm run build --workspace @side-labs/annotate` after changing library source.

- Select text and press Escape or the highlighter icon to keep the mark. Clicking elsewhere discards an empty selection. Choose **Draw box** to anchor a region.
- Type to save a draft. Enter sends a message and Shift+Enter inserts a line. **Question** adds a scripted reply labeled **Mock AI**. No model is called.
- Click a mark or choose it in **Notes** to reopen its thread. Sets A and B demonstrate filtering. They share one store and have no separate access controls.
- Click the page number to jump to a page or section. The demo enables heading detection when a short PDF lacks bookmarks.

The local demo keeps notes in memory until you change files or reload.

## Optional SQLite preview

The [preview launcher](../../scripts/annotate-preview.mjs) uses an active user-owned Tailscale node with MagicDNS and HTTPS. It serves the built demo and one PDF to the node owner's account over Tailscale Serve. Choose an unused HTTPS port and keep the source PDF and database outside the checkout.

```sh
npm run build
node scripts/annotate-preview.mjs /path/to/input.pdf /path/to/notes.sqlite 8452
```

Use the URL printed by Tailscale and stop the foreground process with Ctrl+C. The preview keys the annotation set by a SHA-256 hash of the PDF. Reuse the same file bytes and database to restore notes. Wait for saving to finish before closing. A stale write returns a conflict, so use one editing window at a time.

## Integration points

- [main.tsx](main.tsx) connects viewer events to page navigation, selections, loading states and notes.
- [composer.tsx](composer.tsx) implements the conversation UI. [use-selection.ts](use-selection.ts) waits for the selection gesture to finish.
- [storage.ts](storage.ts) manages browser state and serializes writes. [store.mjs](store.mjs) validates snapshots and saves them to SQLite.
- [Browser tests](../../tests/annotate.spec.mjs) use generated PDFs and isolated storage.
