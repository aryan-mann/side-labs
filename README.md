# Side Labs

Three TypeScript libraries for building editors, PDF readers and long-running agents. Each package has its own entry points and examples. The application supplies storage, permissions and UI.

| Package | What it does | Try it | Release |
| --- | --- | --- | --- |
| [Block Editor](packages/block-editor/README.md) | Edit structured documents, render saved JSON and convert supported Markdown or MDX. | [Browser demo](apps/block-editor-demo/README.md) | [0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/block-editor-v0.0.1) |
| [Annotate](packages/annotate/README.md) | Read PDFs, highlight text, mark regions and draw with a pen or touch input. | [PDF demo](apps/annotate-demo/README.md) | [0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/annotate-v0.0.1) |
| [`@side-labs/meta-harness`](packages/meta-harness/README.md) | Run durable conversations with tools, approvals, editable queues and background work. | [Terminal demo](packages/meta-harness/examples/bun.ts) · [Worker example](packages/meta-harness/examples/cloudflare) | [0.0.1](https://github.com/aryan-mann/side-labs/releases/tag/meta-harness-v0.0.1) |

## Get started

Use Node.js 24 and pnpm 12.17.0 from the repository root. The workspace pins pnpm in `package.json`.

```sh
pnpm install --frozen-lockfile
```

Choose a demo. The browser demos bind to loopback. The terminal demo runs on Node.js with a mock model and in-memory storage. It needs no API key.

```sh
pnpm run dev                      # Block editor at http://127.0.0.1:4173
pnpm run dev:annotate             # PDF reader at http://127.0.0.1:4180
pnpm run demo:meta-harness         # Interactive agent session
pnpm run demo:meta-harness --demo  # Scripted session that exits on completion
```

In the interactive session, enter `/ask`, type two follow-ups and try `/send 2`. The second message interrupts the waiting turn. The first stays queued for the next turn. Use `/retry` to simulate a disconnected model stream.

## Use a package

Each library builds to its own `dist/` directory. The workspace packages have `private: true` to prevent accidental registry publication. Install a [release archive](https://github.com/aryan-mann/side-labs/releases) or build one locally.

```sh
pnpm run pack:block-editor
pnpm run pack:annotate
pnpm run pack:meta-harness
```

Install the resulting `.tgz` in the consuming app with `pnpm add /path/to/package.tgz`. Check the package README for peer dependencies and examples.

- **Block Editor** — [Integration guide](docs/editor-integration.md) · [Document formats](packages/block-editor/src/interchange/reference.md) · [Design decisions](docs/editor-design.md)
- **Annotate** — [Viewer, anchors and ink](packages/annotate/README.md) · [Demo storage and PDF export](apps/annotate-demo/README.md)
- **Meta Harness** — [Storage adapters](packages/meta-harness/README.md#bring-your-own-storage) · [Queue controls](packages/meta-harness/README.md#optional-conversation-controls) · [Extension and permission hooks](packages/meta-harness/README.md#dynamic-extensions-and-tool-permissions)

## Verify locally

```sh
pnpm run check
pnpm test
PLAYWRIGHT_BROWSERS_PATH=0 pnpm exec playwright install chromium --only-shell
pnpm run test:browser
```

Set `BLE_TEST_PORT` if port 4174 is busy. Run `pnpm run measure` for browser bundle sizes and the [long-document benchmark](docs/editor-benchmarks.md), or `pnpm --filter @side-labs/meta-harness run profile` for synthetic agent workloads.

## Local acceptance and releases

The maintainer reviews contributions and decides what goes into `main`. For a fix, include a way to reproduce the problem and a focused regression test. For an API change, update the affected package guide. Run the relevant checks locally while editing. There are no required hosted checks or automatic releases.

Before a release, run `pnpm run accept` for a frozen install, type checks, production builds, Node and Worker tests, archive checks and Chromium tests. Install the browser once as described above. An acceptance failure stops the release.

| Command | Effect |
| --- | --- |
| `pnpm run release:check` | Read the active GitHub account and repository permissions with `gh`. |
| `pnpm run release:prepare meta-harness` | Run acceptance and write a local archive and SHA-256 file in a fresh directory under `release/`. Local edits are allowed. |
| `pnpm run release:draft meta-harness` | Run the checks again on clean `main` at the GitHub commit, then upload the archive and checksum to a new GitHub draft. |

Use `annotate`, `block-editor` or `meta-harness`. The package manifest determines the version. Review the draft, edit its notes and publish it manually on GitHub. If an upload fails, inspect [existing drafts](https://github.com/aryan-mann/side-labs/releases) before retrying. The commands never bump versions, replace a tag, publish to a registry or publish a draft.

GitHub controls who can [manage releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository). Keep write access with the owner. The draft command refuses other writers, pending invitations and writable deploy keys. Review installed apps and tokens with Contents write permission separately, since they can act outside this command.

## Package index

Open [docs/index.html](docs/index.html) locally. To host it, choose **Deploy from a branch** in [Pages settings](https://github.com/aryan-mann/side-labs/settings/pages) and select `main` and `/docs`. The whole folder becomes public. GitHub runs its own [Pages deployment](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) when changes are pushed.
