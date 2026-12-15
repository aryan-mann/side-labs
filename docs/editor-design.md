# Block editor design

The editor and reader share a versioned JSON format. A host can render a saved document without loading the editing runtime. The browser editor uses ProseMirror for transactions, selection, input rules and undo history. The reader validates the same document before creating DOM nodes.

## Choosing a representation

| Content | Representation | Why |
| --- | --- | --- |
| Headings, lists, links and text formatting | Native nodes and marks | Keyboard navigation, paste and undo work across the document. |
| Tables, collapsible sections and columns | Native v3 nodes | Editing and rendering need the full document structure. Save as JSON to preserve it. |
| Application-specific components | Registered visual blocks | The document stores a kind and validated JSON props. The host supplies the renderer and inspector. |
| Private media | Stable asset ID | The host resolves access for each viewer and can revoke a temporary URL on teardown. |
| Outline, selection and save indicators | View state | Navigation and status changes leave document history untouched. |

## Custom actions

Use `selectionActions` for actions on the current selection. For work that might finish later, capture a selection context with `captureSelection()`. A host can show a proposed edit, let the author review it and apply it as a single undoable transaction. If the user has changed the document or closed the editor, the stale context refuses the write. Capture a new selection before trying again.

For example, a host might offer **Shorten paragraph**. Read just the selected text, compute a suggestion, then show the original and the proposed replacement together. Keep the original intact until the author accepts. The host decides whether any text can leave the browser.

Use a block inspector for structured data. An inspector can edit validated props in a draft and apply them in one step. Cancel any pending work when the inspector's signal aborts.

## Extending the format

Before adding a node, define how it loads, edits, renders and round-trips. Exercise undo, copy and paste, keyboard navigation, and an independent reader. Test older documents against the new validator. Reject unsupported interchange explicitly so an export cannot silently drop content.

See the [integration guide](editor-integration.md) for persistence and lifecycle details.
