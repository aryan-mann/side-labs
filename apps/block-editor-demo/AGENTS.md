# Block editor demo

Use only public `@side-labs/block-editor` imports. This app owns its examples, visual theme, app controls and browser-local save/recovery; do not move them into the library. Keep examples synthetic and focused on primitives and the optional media pack. Prove app-defined components in independent host tests rather than shipping domain-specific demo blocks.

The root Vite config builds this app to `dist-demo/` for browser tests and the owner-only preview. Keep that output path stable unless updating both consumers. Run root checks; do not change preview exposure or write to consumer projects from this app.
