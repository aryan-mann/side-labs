# Side Labs

Three TypeScript libraries for building editors, PDF readers and long-running agents. Each package has its own entry points and examples. The application supplies storage, permissions and UI.

| Package | What it does | Try it |
| --- | --- | --- |
| [Block Editor](packages/block-editor/README.md) | Edit structured documents, render saved JSON and convert supported Markdown or MDX. | [Browser demo](apps/block-editor-demo/README.md) |
| [Annotate](packages/annotate/README.md) | Read PDFs, highlight text, mark regions and draw with a pen or touch input. | [PDF demo](apps/annotate-demo/README.md) |
| [`@side-labs/meta-harnes`](packages/meta-harnes/README.md) | Run durable conversations with tools, approvals, editable queues and background work. | [Bun CLI](packages/meta-harnes/examples/bun.ts) · [Worker example](packages/meta-harnes/examples/cloudflare) |

## Get started

Use Node.js 24 and npm from the repository root.

```sh
npm ci
npm run build:package
```

Choose a demo. The browser demos bind to loopback. The terminal demo uses Bun, a mock model and in-memory storage. It needs no API key.

```sh
npm run dev                              # Block editor at http://127.0.0.1:4173
npm run dev:annotate                     # PDF reader at http://127.0.0.1:4180
bun packages/meta-harnes/examples/bun.ts  # Interactive agent session
```

In the terminal, enter `/ask`, type two follow-ups and try `/send 2`. The second message interrupts the waiting turn. The first stays queued for the next turn. Use `/retry` to simulate a disconnected model stream.

## Use a package

Each library builds to its own `dist/` directory. The npm workspaces have `private: true` to prevent accidental registry publication. Install a [release archive](https://github.com/aryan-mann/side-labs/releases) or build one locally.

```sh
mkdir -p release
npm pack --workspace @side-labs/block-editor --pack-destination release
npm run pack:annotate
npm run pack:meta-harnes
```

Install the resulting `.tgz` in the consuming app with `npm install /path/to/package.tgz`. Check the package README for peer dependencies and examples.

- **Block Editor** — [Integration guide](docs/editor-integration.md) · [Document formats](packages/block-editor/src/interchange/reference.md) · [Design decisions](docs/editor-design.md)
- **Annotate** — [Viewer, anchors and ink](packages/annotate/README.md) · [Demo storage and PDF export](apps/annotate-demo/README.md)
- **Agent harness** — [Storage adapters](packages/meta-harnes/README.md#bring-your-own-storage) · [Queue controls](packages/meta-harnes/README.md#optional-conversation-controls) · [Extension and permission hooks](packages/meta-harnes/README.md#dynamic-extensions-and-tool-permissions)

## Verify locally

```sh
npm run check
npm test
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium --only-shell
npm run test:browser
```

Set `BLE_TEST_PORT` if port 4174 is busy. Run `npm run measure` for browser bundle sizes and the [long-document benchmark](docs/editor-benchmarks.md), or `npm run profile --workspace @side-labs/meta-harnes` for synthetic agent workloads.
