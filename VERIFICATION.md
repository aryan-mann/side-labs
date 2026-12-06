# Verification

## 0.1.0 proof of concept (historical baseline)

## Checks

- `npm run check`: strict TypeScript for the package and demo passes.
- `npm test`: 6 Node tests pass. They cover versioned schema validation and normalization, valid/invalid visual props, Markdown semantic round trips, restricted MDX literal props, rejection of unsupported HTML/JSX/expressions/ESM, and unrepresentable content.
- `npm run test:browser`: 6 Playwright Chromium tests pass (5 behavior tests plus the long-post check). They exercise slash navigation, formatting, undo/redo, list nesting/lifting, real pointer drag and keyboard reordering, moving mixed top-level blocks, undo of reordering, local save/reload, read-only snapshot, escaping literal props, plain-text clipboard, lazy interchange and atomic rejection of invalid imports.
- Both foundation fixtures were bundled and smoke-mounted in headless Chromium. The npm tarball was built by `npm pack` (11 files, 16,462 bytes packed; dependencies excluded) and installed in an independent temporary npm project. The editor, standalone document API, optional interchange and CSS all resolved, and a strict TypeScript consumer compiled against the installed declarations. Nothing was published.
- The owner-only Tailscale Serve URL was tested over HTTPS: the built editor and dynamic MDX export worked in headless Chromium. The origin denied unauthenticated requests, Tailscale replaced a caller-supplied identity header, and Funnel was off for the preview port.

## Production footprint

Node 24.22.2; Vite 7.3.8 production demo build. Standalone entries and both architecture fixtures use the same esbuild browser ESM minifier (ES2022, production mode, dependency-inclusive). Sizes are **KiB** (1,024 bytes) measured with `node scripts/measure.mjs --architecture` after `npm run build`.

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
npm ci --prefix scripts/architecture --cache "$PWD/.npm-cache"  # only needed for comparison
npm run build
node scripts/measure.mjs --architecture
```

## Representative large post

Built demo, loopback preview, Chromium headless shell 159.0.8154.6 on Apple M4 (16 GB, macOS 26.4.1); viewport 1360×1000. Seven warm samples in one worker after one discarded run. Fixture: 600 top-level blocks (540 paragraphs, 20 headings, 20 lists, 20 charts), 2,361 total document nodes, 19,975 words in text nodes, 218,333 bytes of compact JSON. Not a cold-start, mobile, Firefox/Safari, memory-use or sustained-typing benchmark.

| Operation | Median | Min–max |
|---|---:|---:|
| Synchronous load/validate/update editor DOM (fixture generation excluded) | 13.3 ms | 13.0–14.5 ms |
| Load button event to second animation frame (includes fixture generation; paint proxy) | 33.9 ms | 28.5–39.1 ms |
| Single inserted character, `beforeinput` to second animation frame (paint proxy) | 21.7 ms | 20.6–31.9 ms |
| Capture and pretty-serialize JSON | 1.6 ms | 1.5–1.9 ms |
| Capture JSON and build detached read-only DOM (excludes attaching/painting) | 2.2 ms | 2.1–2.5 ms |

Reproduce with `npm run measure` (requires the Chromium install above). The demo does not run a host `onChange` callback, autosave, serialize on every keypress, or render a parallel preview while typing. Synchronous revalidation is O(document size) when a snapshot is requested. There is no virtualization; this is a bounded local observation, not a performance guarantee.

## 0.0.1 authoring follow-up

- Strict TypeScript checks, **8 Node tests and 11 Chromium tests** passed. New coverage includes v1 compatibility, v2 shape and round-trip checks, URL allowlisting, flat GFM checklist flags, unsupported callout transfer, outline focus, typing shortcuts, block actions and conversion fidelity, chart inspector validation/undo, snippet persistence/independence, opt-in recovery, and stale/destroyed host action contexts. No AI code or provider was added.
- `npm pack` produced the 11-file **0.0.1** archive (24,684 bytes; dependencies excluded). A clean independent npm install resolved the public entry points, read a v1 document, round-tripped a v2 checklist, and compiled a TypeScript consumer using the editor and host extensions. The archive was not published.
- The same owner-only Tailscale HTTPS preview served the new production build. Chromium exercised the new writing sample, chart inspector and lazy MDX export over the actual Serve URL. Funnel remains off.

### Production sizes

Measured with the same production demo and esbuild methods as the baseline. Values in KiB:

| Asset | Raw | gzip | Brotli |
|---|---:|---:|---:|
| Editor JS, dependency-inclusive | 240.03 | **76.19** | 66.88 |
| Standalone read-only JS | 6.57 | **2.68** | 2.40 |
| Package CSS as shipped | 4.08 | 1.38 | 1.19 |
| Demo initial JS | 253.28 | 81.25 | 71.13 |
| Demo CSS | 7.96 | 2.51 | 2.18 |
| Demo HTML | 4.69 | 1.65 | 1.25 |
| Demo optional interchange JS | 381.09 | 114.42 | 75.01 |

This adds 5.06 KiB gzip to the base editor entry versus the v0.1 measurement. The optional interchange chunk still loads only on request. The matched architecture fixture now pins the old schema separately so later product additions do not change the comparison’s scope. Its current esbuild artifacts were 65.92 KiB gzip (direct) and 91.41 KiB (Tiptap Core); the historical fixture results above are not a comparison of the complete current editor.

### Same representative long post

Same machine/browser and 600-block, 19,975-word fixture as 0.1.0. Seven warm samples; one discarded run. The demo now schedules outline updates after changes; draft recovery was off. The benchmark does not measure cold load, mobile, typing continuously, memory or cross-browser behavior.

| Operation | Median | Min–max |
|---|---:|---:|
| Synchronous load/validate/update editor DOM | 13.9 ms | 13.3–15.2 ms |
| Load button event to second animation frame | 27.7 ms | 20.1–36.0 ms |
| Single inserted character, `beforeinput` to second animation frame | 26.6 ms | 17.1–32.6 ms |
| Capture and pretty-serialize JSON | 1.8 ms | 1.7–2.0 ms |
| Capture JSON and build detached read-only DOM | 2.7 ms | 2.4–2.9 ms |

The two-animation-frame values are proxies, not measured paint timestamps. Read-only snapshot timing excludes attaching or painting. No virtualization or universal performance claim.

## 0.0.1 usability pass

- TypeScript checks, **8 Node tests and 15 Chromium tests** passed. Regression tests cover narrow/short viewport clipping on scroll and resize, flipping the slash menu and selection toolbar, both quote-boundary keys, rapid arrow-to-start followed by Backspace, the 110 ms drag cue, and reduced-motion mode.
- The private npm archive now contains 13 files and is 26,809 bytes excluding installed dependencies. A clean install verified the editor, reader, interchange and CSS exports. The owner-only HTTPS preview was exercised with its short-viewport slash popup, fast keyboard quote removal and chart inspector.
- Measured production gzip sizes: editor **83.55 KiB** (+7.36 KiB versus the pre-polish build), standalone reader **2.68 KiB** (unchanged), editor CSS **1.58 KiB**, initial demo JS **88.70 KiB**, optional interchange **114.42 KiB**. Floating UI is an editor dependency only.
- Same 600-block fixture, same M4/headless Chromium setup and seven warm samples: synchronous load/DOM update 13.4 ms median (13.0–13.9), load event to second frame 32.5 ms (28.3–37.9), single input to second frame 21.3 ms (18.6–24.4), JSON snapshot/serialize 5.6 ms (1.6–6.0) and detached reader render 2.8 ms (2.3–3.0). This does not certify other browsers or devices.

### Animated reorder follow-up

- TypeScript, **8 Node tests and 16 Chromium tests** passed. The new pointer regression checks that the dragged block follows the pointer, neighbors move before release, DOM/document order stays unchanged during preview, and Escape restores layout without a history event. The existing test still checks drop and structural undo. The visual preview and Escape were also exercised on the owner-only HTTPS demo.
- Neighboring blocks settle in 140 ms or instantly with reduced motion. The drag preview is visual-only; only a valid drop commits. The unchanged-version private archive (15 files, 28,285 bytes; dependencies excluded) was smoke-installed outside the workspace.
- Editor bundle **84.34 KiB gzip**, standalone reader **2.68 KiB**, stylesheet **1.60 KiB**, and optional interchange **114.42 KiB**. Same 600-block fixture and local Chromium protocol: synchronous load median 13.2 ms (13.1–14.0), load to second frame 32.3 ms (28.6–36.8), single input to second frame 21.2 ms (15.7–28.8). These are load/edit measurements, not measurements of drag frame rate.

### Focus and drag handle polish

- TypeScript, **8 Node tests and 17 Chromium tests** passed. Keyboard tests check a thin neutral translucent outline, matching chart/selection corners, and a visible outline in forced-colors mode. Pointer tests check that the handle moves by the same vertical distance as the lifted block and returns with it on Escape. Both were smoke-tested on the private HTTPS demo.
- The private `0.0.1` archive (15 files, 28,502 bytes; dependencies excluded) was smoke-installed outside the workspace. Editor **84.42 KiB gzip**, reader **2.68 KiB**, package CSS **1.74 KiB**, optional interchange **114.42 KiB**. The repeated 600-block Chromium benchmark measured median synchronous load **13.2 ms** (13.0–14.2), load to the second frame 30.6 ms (26.5–35.5), and single input to the second frame 22.0 ms (18.5–24.2); no drag frame-rate claim.

### Light, Dark and System appearance

- TypeScript, **8 Node tests and 19 Chromium tests** passed. Appearance regressions cover the System default and live device changes, both explicit overrides across reload, dark palettes in the editor, chart settings and an already-rendered snapshot, unchanged JSON export and no theme change in undo history. A separate Chromium smoke test exercised all three modes on private HTTPS; Tailscale Serve remained active with Funnel off.
- Editor JS **84.42 KiB gzip**, reader **2.68 KiB**, package stylesheet **2.03 KiB** (up from 1.74 KiB), optional interchange **114.42 KiB**. The private `0.0.1` archive (15 files, 29,018 bytes; dependencies excluded) was smoke-installed offline in a clean consumer. Same 600-block fixture: median synchronous load **13.1 ms** (12.9–13.9), load to the second frame 29.6 ms (27.3–36.8), single input to the second frame 21.2 ms (18.5–21.7).

### Media, formatted paste and native layouts

- TypeScript, **10 Node tests and 23 Chromium tests** passed. New browser cases exercise every media presentation, image ordering/captions, one-step layout undo and redo, inspector and reader parity, gallery assets, keyboard slideshow/carousel navigation, external asset gating, safe bookmark links, table keyboard and row actions, persisted collapse, responsive columns, and formatted paste with unsupported resource markup. v3 tests cover malformed native structures and verify that lossy Markdown/MDX export fails. A separate smoke test on the owner-only HTTPS demo verified image loading, view switching, carousel navigation, read-only structures and formatted paste; Serve active, Funnel off.
- The unchanged-version private archive has **20 files, 40,794 bytes** (dependencies excluded) and was smoke-installed offline in a clean consumer. Core editor **87.03 KiB gzip**, standalone reader **3.24 KiB**, core stylesheet **2.49 KiB**, optional media **3.98 KiB JS / 1.54 KiB CSS**, lazy interchange **114.42 KiB**. Media's standalone measurement includes shared URL validation (a host build can deduplicate it). The production demo includes local fixture art; the package does not.
- Same 600-block / 19,975-word fixture in Chromium: synchronous load median **13.9 ms** (13.6–14.7), load to second frame **31.4 ms** (29.4–32.3), single input to second frame **29.6 ms** (18.1–37.2). The unchanged fixture does not measure image decoding, table editing at the size limit, drag frame rates, or cross-browser behavior.

### Consumer fit and inspector polish

- TypeScript, **11 Node tests and 27 Chromium tests** passed. Tests cover the anchored single-layout-control media inspector and Escape focus return, chrome-free editing and lazy immutable edit/load snapshots, host component styling/teardown, host-owned picker outside the editor subtree, stable ID-only media writes, abort/revocation, unavailable assets and reference-only validation. The final private HTTPS build was exercised at desktop/light and narrow/dark widths; the popup fit without covering its trigger, the action row stayed compact, and Funnel stayed off. Brainhome itself was inspected read-only, not run with this package.
- Clean offline consumer verified the private **0.0.1** archive (**23 files, 47,106 bytes** excluding dependencies), DOM-free imports and all style exports. Core editor JS **88.05 KiB gzip**, standalone reader **3.35 KiB**, optional media **5.71 KiB JS / 1.72 KiB CSS**, combined default CSS **2.95 KiB** (reader-only content **1.14 KiB**), optional interchange **114.42 KiB**.
- Same 600-block / 19,975-word Chromium fixture: synchronous load median **13.6 ms** (13.2–14.0), load to the second frame **29.6 ms** (27.2–36.9), input to the second frame **25.9 ms** (21.8–36.7). The browser tests were run on an alternate loopback port rather than interrupt Brainhome’s worker on the default port.

### Demo chart removal

TypeScript, **11 Node tests and 29 Chromium tests** passed. The chart, toolbar/slash insertion, sample data, styles and inspector are gone from the demo. Old browser saves containing that unregistered kind are rejected without changing their stored JSON or replacing the current document. An independent host component test verifies its own DOM renderer, validated and undoable settings, and JSON round-trip of only the registered kind and versioned props. No library runtime or tarball change. The owner-only HTTPS preview was rechecked (no chart; writing and media samples work; Funnel off).

Initial demo JS: **98.42 KiB gzip**; demo CSS: **4.99 KiB gzip**. The revised large-post fixture replaces 20 charts with 20 plain paragraphs (600 top-level blocks / 20,215 words); warm synchronous load median **12.2 ms** and snapshot render **2.0 ms**. The fixture changed, so these are not direct before/after speed comparisons.

### Monorepo baseline

A clean copy of tracked sources installed offline from the root npm lockfile, passed `npm run check` and all **11 Node tests**, and built the relocated demo into the same `dist-demo/` path. All **29 Chromium checks** passed against the reorganized source. The private tarball and existing preview were not changed; generated build and release artifacts remain outside Git.
