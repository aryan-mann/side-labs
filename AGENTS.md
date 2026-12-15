# Side Labs monorepo

This is a local-first pnpm workspace for small reusable libraries. All packages are private by default. Read any closer `AGENTS.md` before editing a package or app.

## Layout and ownership

- `packages/<name>/`: reusable source, its public exports, TypeScript types, package README and build script. Add new libraries here as `@side-labs/<name>` workspace packages. Keep package-specific dependencies in the package that uses them and check in the root `pnpm-lock.yaml` when workspace dependencies change.
- `apps/`: private demos and integration harnesses; consume workspace packages through their public entry points. Library code must not import app code.
- `tests/`: Node contract tests and Chromium checks. Use an independent host fixture to prove integration behavior instead of making demo code a package feature.
- `scripts/`: repository tooling. `scripts/architecture/` is a standalone benchmark with its own lockfile, not a workspace.
- Keep generated `dist/`, `dist-demo/`, `release/`, test output, caches, `node_modules`, and local credentials/settings out of Git. Do not put private fixtures or secrets in source or logs.

## Work and verify from the repository root

```sh
pnpm install --frozen-lockfile
pnpm run dev              # Block editor demo, loopback only
pnpm run check            # Package build/types and demo type check
pnpm test                 # Production build and Node tests
pnpm run test:browser     # After pnpm test; needs Playwright Chromium
```

Install the browser once with `PLAYWRIGHT_BROWSERS_PATH=0 pnpm exec playwright install chromium --only-shell`. If the browser-test port is occupied, use `BLE_TEST_PORT=4195 pnpm run test:browser` or another unused loopback port; do not stop unrelated services. Run `pnpm run measure` for changes to hot paths or bundle size. Update the affected package README or consumer contract when changing public interfaces, and add a regression test at the relevant boundary.

## Scope and release

Keep host app storage, identity, policies, and UI out of libraries. Do not publish packages, push to a remote, or deploy without explicit authorization. The existing private demo uses owner-only Tailscale Serve, never Funnel. The private tarball is a local consumer artifact; don't overwrite an archive pinned by consumers for a documentation-only or demo-only change.
