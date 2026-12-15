# Annotate demo

This app consumes the [Annotate package](../../packages/annotate/README.md) through its DOM types, React binding and stylesheet. The app owns the toolbar, section picker, threads, mock replies and storage. None of those ship in the library.

## Run locally

Use Node 24. From the Side Labs root, run `pnpm install --frozen-lockfile` and `pnpm run dev:annotate`. Open [the demo](http://127.0.0.1:4180/) and choose a PDF. The development server uses the built package, so rebuild with `pnpm --filter @side-labs/annotate run build` after changing library source.

- Select text and press Escape or the highlighter icon to keep the mark. Clicking elsewhere discards an empty selection. Choose **Draw box** to anchor a region.
- Type to save a draft. Enter sends a message and Shift+Enter inserts a line. **Question** adds a scripted reply labeled **Mock AI**. No model is called.
- Click a mark or choose it in **Notes** to reopen its thread. Sets A and B demonstrate filtering. They share one store and have no separate access controls.
- Click the page number to jump to a page or section. The demo enables heading detection when a short PDF lacks bookmarks.

The local demo keeps notes in memory until you change files or reload.

## Handwriting demo

Choose **Try handwriting** to open the included [three-page practice sheet](public/pen-practice.pdf) in writing mode. On other PDFs the pen writes automatically and the mouse selects text. Select the pencil button for explicit pen and mouse drawing, or the text button to disable ink input.

- Try light and firm strokes, short dots and fast loops. The tablet toolbar shows the input type and latest pressure. Drag one or two fingers to pan. Pinch to zoom around the moving midpoint.
- Choose pen, marker or eraser. The color button also sets width. The eraser cuts through ink by default. Tap the circle beside it to adjust size or choose **Erase whole strokes**. Undo and redo operate on the current page and active layer.
- Choose **Select ink** (the lasso). Tap one stroke or draw around several with the pen or mouse. Drag inside to move, pull a corner to resize proportionally, or drag the round arrow to rotate. The trash button deletes the selection. Tap outside to deselect. Each edit takes one undo. Selection covers handwriting and marker strokes on one page of the active layer.
- Open **Ink layers** to create a named layer, switch layers, toggle visibility, clear a page or download a PDF. Layer names persist with their strokes. Visibility and history are session controls.
- The download copies the source plus visible ink in the active set. It writes PDF Ink annotations, pressure-sensitive appearances and an embedded JSON file with stroke samples and metadata. It adds PDF layer groups when the source has no existing layer configuration. Other viewers vary in their support. Importing the embedded data back into this demo is not implemented. Keep the original document and SQLite data for editing.

To regenerate the fixture, run `python3 apps/annotate-demo/worksheet.py /path/to/font.ttf` with ReportLab and a Vietnamese-capable TrueType font. The worksheet is original demo material.

## Optional SQLite preview

The [preview launcher](../../scripts/annotate-preview.mjs) uses an active user-owned Tailscale node with MagicDNS and HTTPS. It serves the built demo and one PDF to the node owner's account over Tailscale Serve. Choose an unused HTTPS port and keep the source PDF and database outside the checkout.

```sh
pnpm run build
node scripts/annotate-preview.mjs apps/annotate-demo/public/pen-practice.pdf /path/to/ink.sqlite 8453
```

Use the URL printed by Tailscale and stop the foreground process with Ctrl+C. The preview keys the annotation set by a SHA-256 hash of the PDF. Reuse the same file bytes and database to restore notes. Wait for saving to finish before closing. A stale write returns a conflict, so use one editing window at a time.

## Integration points

- [main.tsx](main.tsx) connects viewer events to page navigation, selections, loading states and notes.
- [composer.tsx](composer.tsx) implements the conversation UI. [use-selection.ts](use-selection.ts) waits for the selection gesture to finish.
- [storage.ts](storage.ts) manages browser state and serializes writes. [store.mjs](store.mjs) validates snapshots and saves them to SQLite.
- [Browser tests](../../tests/annotate.spec.mjs) use generated PDFs and isolated storage.
