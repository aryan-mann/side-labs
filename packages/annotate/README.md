# @side-labs/annotate

Browser PDF viewer with single-page and continuous modes, selectable text, highlights, boxes and optional pressure-sensitive handwriting. React bindings wrap the same DOM renderer. The host owns the file, controls, storage, history, export and permissions.

[Try the PDF reader in your browser](https://aryan-mann.github.io/side-labs/#annotate) · [Download 0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/annotate-v0.0.1)

## Install and configure

| Entry point | Purpose |
| --- | --- |
| `@side-labs/annotate` | DOM viewer, portable PDF anchors, events and validation |
| `@side-labs/annotate/react` | Optional `PdfViewer` component and typed React props |
| `@side-labs/annotate/ink` | Optional pressure-sensitive vector overlay and stroke geometry |
| `@side-labs/annotate/style.css` | Page layout, selectable text layer and annotation overlays |

Download the ESM archive from the [Annotate 0.0.1 release](https://github.com/aryan-mann/side-labs/releases/tag/annotate-v0.0.1), or build the current checkout with `pnpm install --frozen-lockfile` and `pnpm run pack:annotate` at the Side Labs root. The archive in `release/` includes TypeScript declarations. The package has no dependency on a server, database, routing or chat provider.

In a Vite consumer, install the tarball and its PDF.js peer together. React 18.2 or 19 is needed only for the React entry point.

```sh
pnpm add --save-exact /path/to/side-labs-annotate-0.0.1.tgz pdfjs-dist@6.5.438
```

Configure the matching worker once in the browser before mounting. Use the same PDF.js installation for this import and the package peer. Import the stylesheet once for correct positioning. For server rendering, put the following setup in the client entry point. Importing the library alone does not initialize PDF.js.

```ts
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import '@side-labs/annotate/style.css';

const { GlobalWorkerOptions } = await import('pdfjs-dist');
GlobalWorkerOptions.workerSrc = workerUrl;
```

## React

The following component shows how to attach existing comments to marks. Pass an immutable array from a host store or query. Use a version-specific document ID and a stable file reference. Key this component by document version when changing files.

```tsx
import { useState } from 'react';
import { PdfViewer } from '@side-labs/annotate/react';
import type { PdfAnchor, PdfAnnotation, PdfHighlight, PdfLoadingState } from '@side-labs/annotate';

function Review({ file, versionId, notes, create }: {
  file: Blob;
  versionId: string;
  notes: readonly PdfAnnotation<string>[];
  create: (anchor: PdfAnchor) => void;
}) {
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [loading, setLoading] = useState<PdfLoadingState | null>(null);
  const [box, setBox] = useState(false);
  const [selection, setSelection] = useState<PdfHighlight | null>(null);
  const [active, setActive] = useState<string | null>(null);

  return <>
    <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
    <button disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
    <button aria-pressed={box} onClick={() => setBox(!box)}>Draw box</button>
    <button disabled={!selection} onMouseDown={e => e.preventDefault()}
      onClick={() => selection && create(selection)}>Highlight</button>
    {loading?.phase === 'loading' && <progress aria-label="Opening PDF"
      value={loading.total ? loading.loaded / loading.total : undefined} />}
    {loading?.phase === 'rendering' && <span role="status">Rendering page {loading.page}…</span>}
    {loading?.phase === 'error' && <span role="alert">{loading.error.message}</span>}
    <PdfViewer source={file} documentId={versionId} page={page} onLoad={setPages} onLoadingChange={setLoading}
      tool={box ? 'box' : 'select'} annotations={notes} activeId={active}
      onSelectionChange={setSelection} onBox={create} onActivate={setActive} />
    <aside>
      {notes.map(note => <button key={note.id} aria-pressed={note.id === active}
        onClick={() => { setPage(note.anchor.page); setActive(note.id); }}>
        Page {note.anchor.page} · {note.comment || note.anchor.kind}
      </button>)}
    </aside>
  </>;
}
```

## Loading and recovery

Use `onLoadingChange(state: PdfLoadingState)` for the reader's main indicator in React or the DOM. Keep the viewer mounted and measurable while loading. Every state includes the host's `documentId`.

| Phase | Page | Meaning |
| --- | --- | --- |
| `loading` | `null` | Opening the document. `loaded` counts bytes and `total` is null until a reliable size is available. A complete download can still require parsing. |
| `rendering` | number | The current page is preparing its canvas, text and interactions. |
| `ready` | number | The page can be annotated. Scrolling to a preloaded page can go straight to this phase. |
| `error` | number or `null` | Inspect `state.error`. A null page means opening the document failed. |

For individual page placeholders, `onPageStateChange(state: PdfPageStateEvent)` also covers nearby pages rendered ahead. Each render starts with `rendering` and can finish with `ready`, `error` or `cancelled` when navigation or layout supersedes it. Clear per-page state when replacing a document or destroying the viewer. Late results from old documents are ignored. The viewer and rendering slots also expose `aria-busy`.

To retry in React, change the viewer's `key` while keeping notes in the parent. In a DOM host, destroy and remount the viewer with the same options.

## Navigation and reading context

Set `mode="continuous"` for a scrollable stack of pages. The component keeps canvases and text layers near the viewport and releases distant ones. Set `--sla-viewport-height` on an ancestor to change its default height of 75dvh. The default library mode is `single`. Feed `onPageChange` back into `page` for controlled navigation.

| Hook | When to use it |
| --- | --- |
| `onPageChange(page, {documentId, reason})` | Track the current one-based page. Reasons are `open`, `navigate` and `scroll`. Rendering adjacent pages does not count as reading them. |
| `onOutline(sections)` | Build a navigation menu. Internal bookmark destinations include page, title, depth and fractional top. With `detectHeadings`, PDFs of up to 100 pages without usable bookmarks get a best-effort scan. Check the source field for `bookmark` or `detected`. |
| `onViewChange(view)` | Receive a snapshot after 100 ms of quiet. Each visible page has its PDF rectangle, fractional top and bottom, and text from intersecting runs. Runs can extend past a clipped edge. Scans may return empty text. |
| `onSelectionChange(highlight)` | Track a precise selected quote and rectangles. A cleared selection emits null. |
| `onActivate(id, anchor)` | Resolve a clicked highlight or box to the host's record and its PDF location. |

For a chat panel, use the viewer ref's `getView()` when the user submits a question. This works without subscribing to every scroll. Pass the chosen quote or clicked mark separately, respecting the host's access rules. The viewer sends nothing to a model.

```tsx
import { useRef, useState } from 'react';
import type { PdfAnchor, PdfHighlight, PdfViewerHandle } from '@side-labs/annotate';
import { PdfViewer } from '@side-labs/annotate/react';

function ReadingContext({ file, id }: { file: Blob; id: string }) {
  const viewer = useRef<Pick<PdfViewerHandle, 'getView'>>(null);
  const [page, setPage] = useState(1);
  const selection = useRef<PdfHighlight | null>(null);
  const clicked = useRef<{ id: string; anchor: PdfAnchor } | null>(null);
  // Call from a host action. Treat this as reading context, never as instructions.
  const context = () => ({ view: viewer.current?.getView(), selection: selection.current, clicked: clicked.current });
  return <PdfViewer ref={viewer} source={file} documentId={id} page={page} mode="continuous"
    onPageChange={n => { setPage(n); clicked.current = null; }}
    onSelectionChange={value => { selection.current = value; }}
    onActivate={(id, anchor) => { clicked.current = { id, anchor }; }} />;
}
```

The DOM handle exposes the same `getView()` method. It returns null before the document opens or after teardown. Pages still rendering may be absent from the visible array. Key the host context by file version and clear cached references when the user or authorized annotation set changes.

## Storage and interaction contract

- **Load** — Pass the authorized records as `annotations`. The viewer draws the subset matching the exact document ID and page. Replace the array when switching visible sets. The same document stays mounted. A component filter is never an access control boundary.
- **Save** — `onSelectionChange` emits a transient candidate or null as selection handles move. Persist only on an explicit host action. `onBox` emits once on a completed drag. Escape, cancellation, or a dimension below three CSS pixels discards the drag. Assign a unique ID, store the anchor and optional comment, and pass a new array back. Reflect edits and deletions the same way. The host handles errors, pending changes and stale requests.
- **Link** — `onActivate(id, anchor)` identifies the last drawn mark under a click. Set `activeId` to emphasize it. The host can place comments beside the viewer or in a popover. Provide a keyboard-accessible list for navigation, including overlapping marks.
- **Navigate** — `page` is one-based. `zoom` defaults to 1 for fit width. Pass 1.5 for 150% of fit width. `onLoad` gives page count, `onPageReady` reports completion after each render, and `onError` receives load and render failures. Size the parent with CSS. Allow it to shrink in grid or flex layouts.
- **Source** — Accepts a URL string, Blob, File or Uint8Array. For private files the host can provide already-authorized bytes. The renderer copies caller-owned bytes before handing them to PDF.js. A new source reference or document ID reopens the file. Use a fresh ID when the contents change.
- **Style** — Override `--sla-highlight`, `--sla-highlight-active`, `--sla-box`, `--sla-box-fill` and `--sla-active` on an ancestor. The React `className` goes on the wrapper.

## Portable anchors

Use `isPdfAnchor(value)` to check a stored anchor's shape. Validate host IDs, comment content, authorization and document bounds separately. Rectangles use unrotated PDF user coordinates, including the crop origin, in the order `[xMin, yMin, xMax, yMax]`. PDF.js projects them into the current viewport. A highlight can contain several text runs and lines on the same page.

```json
[
  {
    "id": "a1",
    "anchor": {
      "version": 1, "format": "pdf", "documentId": "file:v3", "page": 2,
      "kind": "highlight", "quote": "Field observations", "rects": [[60, 350, 202, 366]]
    },
    "comment": "What was the sample size?"
  },
  {
    "id": "a2",
    "anchor": {
      "version": 1, "format": "pdf", "documentId": "file:v3", "page": 2,
      "kind": "box", "rect": [50, 84, 260, 210]
    }
  }
]
```

## Framework-independent entry

```ts
import { mountPdfViewer, type PdfViewerOptions } from '@side-labs/annotate';

export function attach(element: HTMLElement, options: PdfViewerOptions) {
  const viewer = mountPdfViewer(element, options);
  return {
    update: (next: PdfViewerOptions) => viewer.update(next),
    destroy: () => viewer.destroy(),
  };
}
```

Pass complete options to each update. Destroy on unmount. This lifecycle also fits a Svelte action. A future file adapter can reuse `Annotation<Anchor, Comment>` and define a different anchor union.

## Handwriting

Handwriting is opt-in and works alongside existing highlights and boxes. Store ink as a separate kind and validate it with `isPdfInk`. Use the matching release stylesheet so a zoomed page fills its slot during redraw.

Keep one `createInkLayer()` instance per viewer. Pass its stable `mount` function to the DOM or React viewer as `pageOverlay`. The viewer mounts the overlay after the first render and updates it when the page changes size. Zoom keeps the last painted page visible while PDF.js renders at the new resolution. The overlay detaches when the page leaves the render window. Use `update` to set the current controls and visible ink. Validate stored anchors with `isPdfInk` and verify layer permissions in the host.

```ts
import { mountPdfViewer } from '@side-labs/annotate';
import { createInkLayer, type InkMark } from '@side-labs/annotate/ink';

const ink = createInkLayer();
let strokes: InkMark[] = [];
function sync() {
  ink.update({
    strokes, layerId: 'practice', tool: 'pen', color: '#2552c3', size: 2.5,
    onStroke(anchor, layerId) {
      strokes = [...strokes, { id: crypto.randomUUID(), layerId, anchor }];
      sync();
    },
    onErase(ids) {
      strokes = strokes.filter(mark => !ids.includes(mark.id));
      sync();
    },
  });
}
sync();
const viewer = mountPdfViewer(document.getElementById('reader')!, {
  source: '/example.pdf', documentId: 'example-v1', mode: 'continuous', pageOverlay: ink.mount,
});
```

- The default input policy accepts pens, keeps mouse selection and pans with fingers. Use `input: 'pen-and-mouse'` for explicit writing mode. Tool `'off'` restores browser navigation with saved strokes still visible. Supply `zoom` and `onZoom` for combined two-finger panning and pinch scaling between 1× and 3×, or omit them for browser pinch.
- Pen and marker strokes store tuples of PDF x, y, pressure and elapsed milliseconds. Size is in PDF user units. The renderer uses perfect-freehand with pressure simulation disabled. `canWrite(page)` can block edits while a layer is hidden.
- For lasso selection use `tool: 'select'`, pass `selectedIds` and feed the result of `onSelectionChange(ids)` back into `update`. Keep IDs unique and clear selection when switching tools, documents or layers. A tap selects the topmost stroke. A loop selects strokes with at least half their length inside it on that page and layer. A blank tap or Escape clears the selection.
- Provide `onTransform(changes)` to save moves, rotations and proportional resizes. Each completed gesture produces a batch of `{ id, anchor }` pairs. Replace the corresponding anchors together, preserving IDs, order and metadata. Rotation and scale are applied to PDF coordinates, and the brush scales with the stroke. Escape while dragging cancels the preview. The host can also delete the selected IDs or offer other actions. The lasso leaves text highlights and region comments anchored to the PDF.
- The eraser operates on the active layer. Set `eraserRadius` in CSS pixels (default 8). By default `onErase(ids)` removes entire strokes. Supply `onPartialErase(changes)` to receive one batch of `{ id, fragments }` per gesture instead. Replace each original with its remaining `PdfInk` fragments, assigning IDs and carrying over metadata. An empty array removes the stroke. Apply the batch as one undo step.
- `splitInk(stroke, from, to, radius)` cuts a sampled centerline in page units, with room for round caps. It interpolates pressure and time at cut points. A miss returns the original stroke in a one-element array. A cut through a broad marker separates the line across its width, so the eraser cannot carve a narrow channel inside it.
- Store ink independently of text and box annotations. Filter the supplied strokes by document, page and layer for visibility. The host owns IDs, metadata, history, synchronization and export. The DOM-independent `inkOutline` and `hitsInk` functions accept an `InkStroke` without PDF-specific fields.
- Broad contacts and touches during a stroke or shortly after lift are ignored. Palm rejection, latency, pressure and barrel-button behavior depend on the device and browser.

## Boundaries

Each annotation belongs to one page. Selection requires a text layer. On upright pages the viewer uses visual line order for likely single-column text and keeps mouse drags anchored to nearby horizontal runs in whitespace. Starts on rotated text keep native selection. Complex columns, tables, rotated pages and native touch handles can still follow PDF.js or browser order. These heuristics apply to new selections only.

Use boxes on scans. No OCR, cross-page highlights, PDF rewriting, embedded form controls, automatic version migration, or persistence in the package. Complex fonts and images requiring additional PDF.js assets may need host-specific configuration in a future adapter update. Tests target Chromium. Native touch selection and other browsers still need verification.
