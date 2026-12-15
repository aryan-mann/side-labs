# Block editor demo

This app is a local integration harness for `@side-labs/block-editor`, not a second library.

## Run

From the [monorepo root](../../README.md) (Node 22.12+, Node 24 recommended):

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

Open **http://127.0.0.1:4173**. The dev server is loopback only; stop it with `Ctrl+C`.

- Use **Appearance** to choose **Light**, **Dark**, or **System** (the default). System follows your device as it changes. The choice is saved in this browser, separately from the document.
- Select text for the floating formatting and link toolbar. Use **Ctrl/⌘+K** to edit/remove a link, or **Alt+F10** to focus the selection toolbar. Only absolute HTTP(S) URLs are allowed; the editor doesn't navigate when you click an editing link.
- Click the dotted handle to duplicate, delete, move or convert a text block. Drag the same handle to reorder: neighboring blocks slide into their provisional positions as you move, and releasing commits one undoable move. Press **Escape** while dragging to restore the original order without an edit. Use **Alt+Shift+↑/↓** (Option+Shift on macOS) for keyboard reordering. Conversions that would lose content are disabled; a whole list moves as one block.
- Type `/` in a new top-level paragraph to insert. Type `#`/`##`/`###`, `-`, `1.` or `>` followed by a space to start a heading, list or quote. Enter also converts a line containing only a triple-backtick fence and optional language. **Ctrl/⌘+Enter** exits a code block. Use **Tab** / **Shift+Tab** for ordinary nested lists. Checklists are flat and their checkboxes are undoable.
- Try **Load writing blocks** for checklists, callouts, quotes, code and links.
- Try **Load media & layouts** for the expansion. Insert **Media** from the slash menu, then use **Manage images** to add images, alt text and captions, or reorder the items. The block’s **Media layout** picker switches immediately between **Image** (stacked), **Gallery** (uniform tiles), **Masonry** (variable-height columns), **Slideshow** (one image at a time), and **Carousel** (a horizontal strip with neighboring images visible). Switching preserves the collection and is one undoable edit. **Video** uses native playback; **Bookmark** is a link card with an optional label and description, not an embed or a fetched preview.
- Insert a **Table**, **Collapsible section**, **Two columns**, or **Three columns** from the slash menu. Use **Tab / Shift+Tab** to move between table cells and the block menu to add/remove rows and columns at the end. Tables have a header row and no merged cells. Enter in a section title moves into the body; its arrow persists the open/closed state. Columns stack at narrow widths. Use **Ctrl/⌘+Enter** to exit a structure to the paragraph below it.
- Paste preserves supported headings, paragraphs, lists, bold, italic, code, and safe links where the source provides them. Unsupported clipboard structures (including tables) may fall back to plain text. Pasted HTML, images, and embeds are never mounted as-is.
- Use the collapsible **Document outline** to jump to a heading. **Reusable snippets** copy the selected top-level blocks (or current block) into browser-local storage; inserting a snippet makes an independent copy below the active block. Optional **Draft recovery** stores a separate browser-local copy only when turned on for the session; it never silently replaces the document.
- **Save locally** stores one browser-local slot. **Load saved**, sample loading, and import replace the current document and clear undo history. Save or export before replacing content you want to keep. **Render preview** takes an independent read-only snapshot. JSON is the most faithful transfer format. The seeded **Load example** document (as opposed to **Load writing blocks**) also exports to Markdown and restricted MDX.

Older browser saves that contain the removed demo chart are rejected without rewriting the saved copy. The package does not provide a chart renderer.
