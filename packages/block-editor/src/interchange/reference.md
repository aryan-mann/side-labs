# Optional Markdown / MDX interchange

Import `importMarkdown` and `exportMarkdown` from `@side-labs/block-editor/interchange`. Both are synchronous and return `{ ok: true, value, diagnostics }` or `{ ok: false, diagnostics }`. A failed operation has **no** document or text value: the first error rejects the whole operation. Diagnostics have `severity`, `code`, and `message`, plus 1-based `line` and `column` when the parser or an offending AST node provides them. Warnings on a successful result report fidelity limits, not partial recovery from unsupported nodes.

Runtime dependencies: `mdast-util-from-markdown`, `mdast-util-to-markdown`, `micromark-extension-mdxjs`, `mdast-util-mdx`, `micromark-extension-gfm-task-list-item`, and `mdast-util-gfm-task-list-item`. Add `@types/mdast` as a direct **dev** dependency (use the v4 types with the current v2 Markdown utilities); the adapter imports its types directly. The adapter is optional; consumers that do not use interchange need not load it.

## Markdown subset

`mode: 'markdown'` is the default. Both modes support paragraphs, levels 1–3 headings, bullet/ordered lists, text, strong/emphasis, inline code, and unmarked hard breaks. A list item must start with a paragraph and may then contain paragraphs or nested lists. Imports that use only the original subset produce version 1 documents; links, blockquotes, fenced code blocks, and checklists require and produce version 2. Export accepts v1, v2 or v3 JSON, subject to the supported subset. Tables, collapsible sections, and columns are JSON-only and are rejected on export in either mode.

- **Links:** Titleless inline links (plus CommonMark autolinks in plain mode) are supported when the destination is a fully qualified HTTP or HTTPS URL accepted by the document validator. The destination becomes the `href` of a `link` mark. A link can contain strong/emphasis or inline code, but code still cannot combine with strong/emphasis. Empty links, link titles, reference links and their definitions, repeated nesting of the same mark, and marks on hard breaks are rejected.
- **Blockquotes:** A top-level Markdown blockquote must contain exactly one paragraph. The paragraph's inline content becomes the `blockquote` node's content directly; empty, nested, and multi-block quotes are rejected. `callout` export is explicitly unsupported in both modes.
- **Fenced code:** Top-level backtick and tilde fences are supported. The parsed language is stored as `attrs.language` (`null` if omitted); the body is plain, unmarked text. Indented code and fence metadata are rejected. Export requires the language and body to survive reparse.
- **Task lists:** Only the GFM task-list extensions are enabled. Top-level unordered checklists with exactly one nonempty paragraph per checkbox round-trip in both modes. Mixed checkbox/plain items, nested and ordered checklists are rejected; escaped markers are literal text. Other GFM extensions, e.g. tables and footnotes, are not enabled.

Unsupported AST nodes (including images, HTML, and thematic breaks) are errors, not stripped or converted to text.

In plain mode, MDX is never parsed or promoted later. A sequence that CommonMark sees as text (including text in an inline code span or an escaped component-looking string) stays inert in the document. A sequence parsed as HTML is rejected. MDX mode does not fall back to plain Markdown when MDX parsing fails.

## Restricted MDX

Pass `{ mode: 'mdx', registry }` in both directions. A visual block is a self-closing JSX **flow node at document level**, with an exact registered `mdxName` and one quoted `data` attribute containing literal URI-component-encoded JSON. The decoded value must be a JSON object. For example, if registry kind `notice` has `mdxName: 'Notice'` and its validator accepts `{ "label": "Tip" }`:

```mdx
# Sales

<Notice data="%7B%22label%22%3A%22Tip%22%7D" />
```

The adapter emits the registry kind and decoded `props` as a `visual` node. A visual block does not by itself require version 2. Use `encodeURIComponent(JSON.stringify(props))` for the quoted value (use double quotes around values generated this way). JSON whitespace and equivalent percent/JSON escape spellings can be accepted but are not preserved. Duplicate object keys, negative zero, nonfinite numbers, and numbers whose shortest JavaScript decimal representation changes their decimal value are rejected rather than silently rounded or overwritten.

Component names are case-sensitive simple ASCII identifiers matching `[A-Z][A-Za-z0-9_]*`. A duplicate or invalid `mdxName` makes the MDX configuration invalid. A spec with no `mdxName` can still be used in the editor, but is not interchangeable. The adapter passes the registry to `validateDocument`, which is responsible for enforcing each registered kind's props validator. A validator must accept the payload without changing its data for lossless interchange; validation that adds or rewrites props is rejected. Registry validators are trusted application code and should be pure.

Paired tags (even empty ones), children, inline or nested JSX, fragments, HTML, namespace/member tags, unregistered names, extra or spread attributes, entity substitutions in the encoded value, JavaScript expressions, and ESM are not supported. The MDX tokenizer parses syntax, but interchange does not compile or evaluate it, create DOM, or call renderers. This is a data format, not a general MDX runtime; applications must still treat props as untrusted data in their own renderers. Do not execute an input as MDX in another system based on the adapter's acceptance.

## Fidelity

- **Content vs. source:** The JSON model does not retain Markdown delimiters, indentation, escape/entity spellings, ordered markers after the first, list tight/loose style, or extra blank lines. Import reports `canonicalized-source` when verified re-export differs from the actual input (including a final newline). Canonical Markdown here means the spelling selected by this adapter and its serializer, not a universal normalization. If import succeeds but verified re-export is unavailable, it instead reports `not-reexportable`.
- **Empty documents:** Input with no parsed blocks becomes one empty paragraph (`empty-source`). A document consisting of just one empty paragraph exports as the empty string with a warning. Additional empty paragraphs, empty list items, and empty lists are not invented, dropped, or filled with placeholder text. Blank source lines normally separate blocks, not denote empty paragraphs.
- **Lists:** Item order, paragraph and nested-list structure, and the ordered list's first number are compared on reparse. Markdown numbers can have only 1–9 digits; export allows starts from 0 through 999999999, subject to document validation. Some adjacent lists cannot be kept separate by the serializer using only allowed syntax; export fails if their boundary is not preserved.
- **Breaks:** A parsed soft line ending is part of the text value as delivered by the Markdown parser, not a hard-break node. A parsed hard break is a distinct node. Verbatim original newline style and paragraph-separating blank lines are not promised. Export reparses and checks text values and break nodes; it fails rather than normalizing semantically meaningful whitespace, changing breaks, or silently changing code spans. CommonMark's own parsing rules still apply (for instance, a newline in a source code span is interpreted as a space).
- **Export check:** Text, block structure, node attributes (including visual props and fence language), and mark types and attributes (including link destinations) must survive reparse. Adjacent nonempty text runs with identical marks are equivalent to one run, mark order is immaterial, and absent versus empty node attributes, content, and mark arrays are equivalent. The comparison ignores the document envelope version: a version 2 document using only the original subset can export and import back as version 1 with equivalent content. Some editor states (e.g. edge whitespace under marks or certain overlapping mark ranges) may not have a spelling the serializer can verify. In this case there is no export value. Use the versioned JSON format for full editor fidelity.

## Suggested fixtures

| Input or document | Expected |
| --- | --- |
| Empty input; whitespace-only input | One empty paragraph and `empty-source`; whitespace-only also reports canonicalization |
| `### Title` and a paragraph with `***both***`, `` `code` ``, and an unmarked backslash hard break | Supported nodes; verify text/marks and the separate `hard_break` |
| `3. first` followed by `4. second` | `ordered_list` with order 3 and two items |
| `- first` followed by an indented sublist | List item with paragraph then nested list |
| `-` on a line by itself | Reject empty item |
| `` [**bold** and *emphasis* and `code`](https://example.test) `` | Version 2; each run has the same link destination along with its own formatting |
| Two adjacent links with different URLs | Version 2; their runs and destinations remain distinct |
| A relative or non-HTTP(S) link, a titled link (even with an empty title), or a reference link with its definition | Reject the entire input |
| `> One **paragraph**`; a fenced code block with language `ts` | Version 2; preserve inline quote content or code language and text |
| A quote with two paragraphs, indented code, or a fence with `ts meta` after its opener | Reject the entire input |
| `- [x] done`; `- \[x] literal` | Import the first as a checked v2 task and the second as ordinary list text |
| A valid version 2 document with a `callout` block | Reject export in both modes |
| `#### Too deep`, `![a](b)`, or `<div>html</div>` | Reject the entire input, even after valid blocks |
| The `Notice` example above in MDX mode with matching registry | Heading and one visual, round-trip props |
| `<Notice data={payload} />`, `<Notice data="%7B%7D"></Notice>`, `Text <Notice data="%7B%7D" />`, `export const x = 1`, or `<Notice data="%7B%7D"` in MDX mode | Reject; do not fall back to literals |
| A paragraph with `\<Notice` in plain mode | Inert literal `<Notice` text |
| Valid JSON document containing an empty paragraph between two nonempty paragraphs | Export rejects rather than collapsing the empty paragraph |
