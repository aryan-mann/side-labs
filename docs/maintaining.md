# Maintaining Side Labs

## Verify locally

```sh
pnpm run check
pnpm test
PLAYWRIGHT_BROWSERS_PATH=0 pnpm exec playwright install chromium --only-shell
pnpm run test:browser
```

Set `BLE_TEST_PORT` if port 4174 is busy. Run `pnpm run measure` for browser bundle sizes and the [long-document benchmark](editor-benchmarks.md), or `pnpm --filter @side-labs/meta-harness run profile` for synthetic agent workloads.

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

## GitHub Pages

The playgrounds run in the browser with synthetic examples. The PDF playground opens the bundled worksheet. The agent playground and CLI share one session implementation with a mock provider. The private preview and its SQLite database are separate.

- `pnpm run pages:build` assembles the site in `release/pages/`. The build copies only the public examples, site assets and third-party notices.
- `pnpm run pages:test` exercises the built site under the GitHub project URL in an isolated browser with intercepted requests.
- After local acceptance and a push to `main`, the maintainer can run `pnpm run pages:publish` from a clean checkout. It verifies owner access, builds and tests the site, then pushes a fast-forward update to the dedicated `gh-pages` branch. GitHub Pages serves its root with `.nojekyll`.
- Once deployed, `SIDE_LABS_LIVE=1 pnpm run pages:test` runs the same checks against the live site.

The [social preview](images/social-preview.png) is shared by the site and GitHub repository settings. Update both when changing it.
