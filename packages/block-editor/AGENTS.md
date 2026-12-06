# Block editor package

- Keep `@side-labs/block-editor` private. The browser editor uses direct ProseMirror; `/document` stays independent of the editor runtime. Media and Markdown/restricted MDX remain optional entry points. Keep the exported CSS layers and documented module paths stable.
- Versioned JSON is canonical. Preserve supported versions on read and use a new format version only for an incompatible document shape. Clipboard and interchange must not execute HTML, JSX, code, or expressions; refuse lossy exports instead of silently dropping content.
- Provide document primitives and a generic component registry, not charts or app features. Serialize only kind and validated JSON props. The host owns component renderers, settings and config migrations, theme, persistence, uploads, authorization and asset resolution. Do not persist resolved preview URLs for ID-backed assets.
- Keep editing, validation, and reader behavior consistent. For API changes update `README.md`, cover version/serialization changes with Node fixtures, and use an independent host browser test for callbacks, component lifecycle, or styling.
