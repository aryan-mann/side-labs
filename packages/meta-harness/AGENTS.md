# Agent harness

Independent library over pi-durable. Read README.md before changing behavior.

- Keep application code, credentials, user identities and host-specific tool names out of the library. Test against public exports.
- Keep Pi as the single owner of transcripts, inboxes, tasks, compaction and storage. Add application contracts/extensions, not a second runtime.
- Keep @earendil-works/* versions pinned together. Inspect the installed release before relying on experimental APIs.
- Root exports must remain platform-neutral. Node APIs belong behind `./node`; Cloudflare alarm/storage integration behind `./cloudflare`.
- Durable admission and application receipts belong in one commit; call Pi `submit(tx, draft)` before table writes. Never await a host read from inside a commit holding the same line.
- A replay-safe tool/check is not exactly-once. Require explicit replay declarations, host permission decisions and cooperative cancellation. Credentials/principals live in host closures, not model arguments or durable documents.
- Cloudflare mutations must pre-arm recovery. Keep native alarm writes ordered; never postpone an earlier recovery deadline.
- Keep polls bounded and registered/versioned. Do not add eval or present cooperative timeouts as CPU isolation.
- Validate with the package check, test and worker:check scripts using local fake providers.
