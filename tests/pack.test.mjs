import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

for (const name of ['annotate', 'artifacts', 'block-editor', 'meta-harness']) {
  test(`${name} packs all public entry points and only distribution files`, () => {
    const cwd = new URL(`../packages/${name}/`, import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL('package.json', cwd), 'utf8'));
    const archive = JSON.parse(execFileSync('pnpm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd, encoding: 'utf8',
    }));
    assert.equal(archive.filename, `side-labs-${name}-${manifest.version}.tgz`);
    const files = new Set(archive.files.map(file => file.path));
    assert.ok(files.has('package.json'));
    assert.ok(files.has('README.md'));
    for (const entry of Object.values(manifest.exports)) {
      for (const target of typeof entry === 'string' ? [entry] : Object.values(entry)) {
        assert.ok(files.has(target.replace(/^\.\//, '')), `Missing ${target}`);
      }
    }
    for (const file of files) {
      assert.match(file, /^(?:README\.md|package\.json|dist\/(?:[\w-]+\/)*[\w-]+\.(?:js|d\.ts|css|css\.d\.ts))$/);
    }
  });
}
