#!/bin/sh
# Run from the repository root. Publish the reviewed main revision without switching the checkout.
set -eu
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
test "$(git remote get-url --push origin)" = https://github.com/aryan-mann/side-labs.git
pnpm run release:check
pnpm run pages:build
pnpm run pages:test

revision=$(git rev-parse HEAD)
test "$revision" = "$(git ls-remote origin refs/heads/main | cut -f1)"
test -z "$(git status --porcelain)"
previous=$(git ls-remote origin refs/heads/gh-pages | cut -f1)
if [ -n "$previous" ]; then
  git fetch origin gh-pages
  test "$previous" = "$(git rev-parse FETCH_HEAD)"
  set -- -p "$previous"
else
  set --
fi

# Use an independent index rooted at the generated, allowlisted public files.
export GIT_DIR="$(git rev-parse --absolute-git-dir)"
export GIT_WORK_TREE="$PWD/release/pages"
index_dir=$(mktemp -d)
export GIT_INDEX_FILE="$index_dir/index"
trap 'rm -f "$GIT_INDEX_FILE"; rmdir "$index_dir"' EXIT
cd "$GIT_WORK_TREE"
git read-tree --empty
git add --all
tree=$(git write-tree)
test -f index.html && test -f .nojekyll
if [ -n "$previous" ] && [ "$tree" = "$(git rev-parse "$previous^{tree}")" ]; then
  echo 'Pages is already up to date.'
  exit 0
fi
commit=$(git -c user.email=18741614+aryan-mann@users.noreply.github.com commit-tree "$tree" "$@" \
  -m 'pages: publish the Side Labs playgrounds' \
  -m "What: Publish the static site built from $revision.
Why: Serve the tested demos without running a hosted build.")
git push origin "$commit:refs/heads/gh-pages"
