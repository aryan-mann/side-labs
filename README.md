[![Side Labs](docs/images/side-labs.svg)](https://aryan-mann.github.io/side-labs/)

Five libraries for building document editors, PDF readers, long-running agents, interactive apps and design canvases. Your app controls storage, permissions and UI.

[**Open the playground**](https://aryan-mann.github.io/side-labs/) · [Download packages](https://github.com/aryan-mann/side-labs/releases) · [Run locally](#run-locally)

## Block Editor

Reorder blocks, format text and build image galleries. Save a document as versioned JSON, then render it on a read-only page without loading the editor.

[![Coastal field notes with a selected phrase, formatting tools and a three-image gallery](docs/images/block-editor.png)](https://aryan-mann.github.io/side-labs/#block-editor)

[**Try the editor**](https://aryan-mann.github.io/side-labs/#block-editor) · [Package guide](packages/block-editor/README.md) · [Document formats](packages/block-editor/src/interchange/reference.md) · [Download 0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/block-editor-v0.0.1)

## Annotate

Highlight a passage, draw a box or write directly on a PDF. Anchors and pen strokes stay aligned as you zoom. Open the practice sheet or choose a file that stays in your browser.

[![The PDF viewer on page two of a practice sheet with a highlighted greeting and handwritten ink](docs/images/annotate.png)](https://aryan-mann.github.io/side-labs/#annotate)

[**Try the reader**](https://aryan-mann.github.io/side-labs/#annotate) · [Package guide](packages/annotate/README.md) · [Handwriting](packages/annotate/README.md#handwriting) · [Download 0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/annotate-v0.0.1)

## Meta Harness

Run conversations on Pi Durable with your own storage. Queue a correction during an approval, pause work or retry an interrupted stream. The playground uses the same harness as the CLI with a mock provider and in-memory storage.

[![Terminal replay showing three tool calls and a retry after a disconnect, with the tool executed once](docs/images/meta-harness.gif)](https://aryan-mann.github.io/side-labs/#meta-harness)

[**Try the agent**](https://aryan-mann.github.io/side-labs/#meta-harness) · [Package guide](packages/meta-harness/README.md) · [Storage adapters](packages/meta-harness/README.md#bring-your-own-storage) · [Worker example](packages/meta-harness/examples/cloudflare) · [Download 0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/meta-harness-v0.0.1)

## Artifacts

> **Let your agents communicate with more than just text.**
>
> `@side-labs/artifacts` is an app runtime your agents can understand and you can extend. Give it superpowers like key-value storage, a charting library or access to your own APIs. Artifacts automatically generates a guide so agents can discover what’s available and how to use it.

[![Cabin weekend calculator: adding a fifth guest drops the cost from $240 to $198 each, below the $220 budget.](docs/images/artifacts.gif)](packages/artifacts/README.md#app-code)

The calculator remembers the guest count with one hook. Host the runner on your own infrastructure and switch storage providers without changing the app:

```tsx
const [guests, save, { loading, saving, error }] = useKV('guests', 4);
```

[**See the full example**](packages/artifacts/README.md) · [Runtime config](packages/artifacts/README.md#runtime-config) · [Embedding guide](packages/artifacts/docs/embedding.md)

## Design

Render a single `.artifact.tsx` file as a configurable preview or a canvas with multiple pages of interactive artboards. Name exported components in a static `setup` object. Change shared settings, tweak one board, move it, or pick an element for a comment. The editor returns the revised TSX to the host; it never needs a project folder.

[**Brainhome example**](packages/design/examples/Brainhome.artifact.tsx) · [Editor and embedding guide](packages/design/README.md) · [Options and inspection](packages/artifacts/docs/options.md)

## Run locally

Use Node.js 24 and pnpm 12.17.0. From the repository root, install the workspace and choose a demo.

```sh
pnpm install --frozen-lockfile
pnpm run dev                      # Block Editor at http://127.0.0.1:4173
pnpm run dev:annotate             # Annotate at http://127.0.0.1:4180
pnpm run demo:meta-harness         # Interactive terminal, no API key needed
pnpm run demo:meta-harness --demo  # Scripted session
pnpm --filter @side-labs/artifacts run example  # Open packages/artifacts/dist/cabin.html
```

In the terminal, enter `/ask`, type two follow-ups and try `/send 2`. The second message interrupts the waiting turn. The first stays queued. Try `/retry` to reproduce the disconnect in the recording.

## Use a package

Download a `.tgz` and its `.sha256` file from [GitHub Releases](https://github.com/aryan-mann/side-labs/releases). For example, from the download directory run

```sh
shasum -a 256 -c side-labs-block-editor-0.0.1.tgz.sha256
pnpm add ./side-labs-block-editor-0.0.1.tgz
```

Artifacts is available from source. Build its archive with `pnpm run pack:artifacts` from the repository root. The same pattern works for `pack:block-editor`, `pack:annotate` and `pack:meta-harness`. Each guide lists any peer dependencies. The manifests use `private: true` to prevent registry publication.

[Editor integration](docs/editor-integration.md) · [Design decisions](docs/editor-design.md) · [PDF storage and export](apps/annotate-demo/README.md) · [Local checks, releases and Pages](docs/maintaining.md)

## License

Copyright © 2026 Aryan Mann. All rights reserved. Side Labs has no open-source license. Third-party dependencies retain their own licenses.
