# What to add after the block editor proof of concept

## Recommendation

Make the editor feel complete for common writing before expanding the schema or adding a model. The next slice should let someone put a link in a paragraph, edit a chart without touching JSON, and manage blocks without reaching for the demo toolbar. Then prototype one optional **review-before-apply** AI workflow, with a fake provider first.

This is feature research and a proposed sequence, not implementation approval. The current npm library remains framework-free, versioned JSON is canonical, and read-only rendering must not load the editor or AI.

## What other editors do

| Reference | Useful patterns | What not to mistake for editor core |
|---|---|---|
| [BlockNote](https://www.blocknotejs.org/docs/features/blocks) | Built-in block types, including lists, toggles, tables and media; [selection toolbar](https://www.blocknotejs.org/docs/react/components/formatting-toolbar) and [block-side menu](https://www.blocknotejs.org/docs/react/components/side-menu); registered custom blocks and suggestion triggers. | The size of the full feature set is not a maturity goal for this package. Reference UX only; no dependency or copied code. |
| [Notion](https://www.notion.com/help/writing-and-editing-basics) | Slash commands, selection formatting, to-dos, block actions, simple tables; [heading-linked outlines and collapse](https://www.notion.com/help/columns-headings-and-dividers). | Database views, synced blocks, workspace mentions and permissions are app features. A simple table is not a database view. |
| [Craft](https://support.craft.do/en/introduction/slash-menu) and [Obsidian](https://obsidian.md/help/plugins/outline) | Context-sensitive command discovery and document navigation. Obsidian's outline jumps to headings and can reorder sections. | An editor-side outline or heading fold need not become stored content. A reader-facing toggle block is a separate decision. |
| [Editor.js](https://editorjs.io/tools-api/) | A small core with registered block and formatting tools; [Block Tunes](https://editorjs.io/block-tunes-api/) offer controls around a block without inventing a separate content type. | Different host APIs and storage models; no reason to change our document model to match. |
| [Ghost](https://ghost.org/help/cards/) | Publishing-oriented cards for callouts, toggles, media and bookmarks, plus [reusable snippets](https://ghost.org/help/snippets/). A card bundles purposeful controls with a predictable reader presentation. | Rich URL previews and uploads require services or an explicit host integration. A local snippet is a copy, not cross-document sync. |

### AI patterns

| Pattern | Examples | Fit here |
|---|---|---|
| **Explicit selection edit** | [Notion AI for docs](https://www.notion.com/help/guides/notion-ai-for-docs) offers actions such as rewriting, summarizing or continuing a draft. [Craft](https://support.craft.do/en/ai-assistant/editing) distinguishes discussing changes from applying them. | Best first fit: user chooses an action on selected text; nothing changes until accepted. |
| **Reviewable suggestions** | [BlockNote AI](https://www.blocknotejs.org/docs/features/ai) documents streaming and interactive review. [Tiptap's AI Toolkit](https://tiptap.dev/docs/ai/ai-toolkit/client/agents/review-changes) distinguishes preview-before-apply from apply-first review. | Borrow the preview interaction, not a dependency. A small before/after panel is enough for the first test; fine-grained diffs are optional later. |
| **Continue writing / autocomplete** | [Novel](https://novel.sh/) demonstrates explicitly triggered completion. | Later experiment. Passive suggestions add interruptions, more context sharing and more calls. Try a deliberate “Continue here” first, if users ask. |
| **Reusable generation or broader context** | [Notion AI blocks](https://www.notion.com/help/notion-ai-faqs) support refreshable summaries or custom context. [Craft](https://support.craft.do/en/ai-assistant/models) documents local read-only assistance on supported devices. | Separate from first scope. No provider, background uploads, workspace access, or durable AI-generated block type needed to test the interaction. |

## Proposed order for this package

| Order | Feature | Benefit and boundary |
|---|---|---|
| **1 · Editing basics** | Block action menu: duplicate, delete, convert, and move. Selection toolbar with link edit/remove and basic marks. Markdown typing shortcuts for headings and lists. | The existing commands and drag handle already do some of this work. A reusable command/menu API benefits any host. Links need a safe URL allowlist and tested editor/read-only/interchange behavior; changing a block must not silently drop its content. |
| **1 · Stronger extensibility demo** | Optional host-supplied block inspector plus a validated update command. Use it to edit chart title, labels and values with one undo. | Today chart props are editable only through JSON. A small typed inspector hook makes the registry useful without baking chart controls or a form runtime into the library. |
| **2 · Navigate and reuse** | Generated outline with heading jump and optional view-only collapse; local reusable snippets; consider demo draft recovery. | Great fit for the existing long-post fixture. Keep outline and recovery state outside canonical JSON. Snippets are validated copies, not synced blocks or a storage requirement. |
| **2 · Small content additions** | Quote/callout, checklist, fenced code, then images with alt text via a host asset hook. | Add only when the editor and reader can both render them. Test JSON compatibility and explicitly support or reject export. GFM task list conversion is a separate choice, not something to fake with a bullet. No core uploader, embeds or automatic URL fetching. |
| **3 · Optional AI experiment** | **Tighten** a selected paragraph or **Summarize below** a selected section; prototype with a deterministic fake provider first. | Tests the useful interaction without credentials, cost or sending document data anywhere. Do not add an AI SDK to the base editor or read-only entry. |
| **Later** | Simple tables, cross-block selection and moves if real documents demand it, media polish, mentions via a host resolver, and paste from richer sources only with explicit safe parsing rules. | Tables multiply keyboard, clipboard, nested-editing and interchange cases. Persisted suggestions, comments, multiplayer, workspace search, synced blocks and databases are separate products or host responsibilities. |

## Small AI experiment: how it would work

1. The author highlights content and chooses **Tighten** or **Summarize below**. The UI makes the scope explicit: selection only. No request on typing or idle time. A later real provider is host-supplied and separately approved; app-owned credentials never go into the browser library.
2. Keep the original content untouched while the suggestion is pending or visible. Offer **Replace** (Tighten) or **Insert below** (Summary) and **Discard**. The first version needs no freeform agent, tools, workspace context, streaming or persistent track changes.
3. Accept text or narrowly typed supported blocks only; validate against the editor schema before applying. Render as inert text/JSON, never HTML, scripts or generic MDX. Track the selected range through unrelated edits, and mark the proposal stale if its source changes or disappears. [ProseMirror mappings and decorations](https://prosemirror.net/docs/ref/) are a fit for temporary preview state.
4. On acceptance, apply exactly one undoable change. Cancel, late responses, timeouts and malformed output leave the document untouched. Focus returns to the authoring surface and the controls remain keyboard accessible.

**Verification for any build:** unchanged JSON after preview/discard/errors, valid JSON after Apply, one undo for Apply, range changes handled safely, no background network calls, and no AI dependency in the built core/reader. For non-AI additions, cover keyboard/focus, undo, save/load, editor/reader parity and interchange fidelity; rerun the production size and 600-block checks before claiming the package stayed lean.
