# Block editor benchmarks

## Reproduce the measurements

Run these commands from the repository root with Node.js 24.

```sh
pnpm install --frozen-lockfile
PLAYWRIGHT_BROWSERS_PATH=0 pnpm exec playwright install chromium --only-shell
pnpm run measure
```

The [measurement script](../scripts/measure.mjs) reports raw, gzip and Brotli sizes. The [browser workload](../tests/large.spec.mjs) measures loading, editing, serialization and rendering a separate snapshot of a 600-block document. Timing to a second animation frame approximates visible latency. It includes browser scheduling.

## Interpreting the results

Compare runs with the same browser, machine, viewport and fixture. The current fixture contains 600 top-level blocks and 20,215 words. Earlier runs included 20 custom charts in place of plain paragraphs. The historical baseline below uses that earlier fixture.

## Historical baseline

### Production footprint

Node 24.22.2; Vite 7.3.8 production demo build. Standalone entries and both architecture fixtures use the same esbuild browser ESM minifier (ES2022, production mode, dependency-inclusive). Sizes are **KiB** (1,024 bytes) measured with `node scripts/measure.mjs --architecture` after `pnpm run build`.

| Asset | Raw | gzip | Brotli |
|---|---:|---:|---:|
| Package editor JS (ProseMirror included) | 224.69 | **71.13** | 62.44 |
| Package read-only JS (no editor deps) | 4.51 | **1.95** | 1.75 |
| Package stylesheet, as shipped | 2.34 | 0.89 | 0.75 |
| Demo initial JS (includes chart and fixtures) | 232.36 | 74.48 | 65.24 |
| Demo initial CSS | 5.46 | 1.88 | 1.63 |
| Demo HTML | 3.45 | 1.30 | 0.97 |
| Demo optional Markdown/restricted MDX JS chunk | 375.72 | **112.77** | 73.50 |

The optional adapter is a separate lazy chunk; the browser test confirms it is not requested until interchange is used. Markdown and MDX currently share that chunk: the heavy parser/serializer delivery cost is a tradeoff for checked interchange, and neither loads in the read-only path. Transfer compression depends on the host; the numbers above are compressed file estimates, not localhost response measurements.

### Architecture comparison

| Matched authoring substrate | Raw | gzip | Brotli |
|---|---:|---:|---:|
| Direct ProseMirror | 237.79 | 74.27 | 58.35 |
| Tiptap Core 3.35.1 + `@tiptap/pm` 3.35.1 and minimal local extensions | 294.17 | 91.41 | 79.58 |

Both fixtures mount the same basic block/mark repertoire and include keymap, list operations and history. Neither implements the product's slash/drag/registry UI, persistence or read-only rendering. The ~17 KiB gzip difference is for these entry points specific to this configuration, not an apples-to-apples complete product or a Tiptap performance comparison. The fixtures expose the underlying editor objects as a comparison API, so their optimized subgraphs need not match the production package's.

```sh
pnpm --dir scripts/architecture --ignore-workspace install --frozen-lockfile  # only needed for comparison
pnpm run build
node scripts/measure.mjs --architecture
```

### Representative large post

Built demo, loopback preview, Chromium headless shell 159.0.8154.6 on macOS; viewport 1360×1000. Seven warm samples in one worker after one discarded run. Fixture: 600 top-level blocks (540 paragraphs, 20 headings, 20 lists, 20 charts), 2,361 total document nodes, 19,975 words in text nodes, 218,333 bytes of compact JSON. Not a cold-start, mobile, Firefox/Safari, memory-use or sustained-typing benchmark.

| Operation | Median | Min–max |
|---|---:|---:|
| Synchronous load/validate/update editor DOM (fixture generation excluded) | 13.3 ms | 13.0–14.5 ms |
| Load button event to second animation frame (includes fixture generation; paint proxy) | 33.9 ms | 28.5–39.1 ms |
| Single inserted character, `beforeinput` to second animation frame (paint proxy) | 21.7 ms | 20.6–31.9 ms |
| Capture and pretty-serialize JSON | 1.6 ms | 1.5–1.9 ms |
| Capture JSON and build detached read-only DOM (excludes attaching/painting) | 2.2 ms | 2.1–2.5 ms |

Reproduce with `pnpm run measure` (requires the Chromium install above). The demo does not run a host `onChange` callback, autosave, serialize on every keypress, or render a parallel preview while typing. Synchronous revalidation is O(document size) when a snapshot is requested. There is no virtualization; this is a bounded local observation, not a performance guarantee.

### Text fixture

Initial demo JS: **98.42 KiB gzip**; demo CSS: **4.99 KiB gzip**. The revised large-post fixture replaces 20 charts with 20 plain paragraphs (600 top-level blocks / 20,215 words); warm synchronous load median **12.2 ms** and snapshot render **2.0 ms**. The fixture changed, so these are not direct before/after speed comparisons.
