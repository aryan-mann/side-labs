import assert from 'node:assert/strict';
import test from 'node:test';
import { checkAccess, draftArgs } from '../scripts/release.mjs';

const base = 'repos/aryan-mann/side-labs';
const target = { sha: 'a'.repeat(40), tag: 'meta-harness-v0.0.1' };

/** Supply a synthetic owner-only repository with no existing releases.
 * @param {Record<string, unknown>} changes - API responses to replace for this scenario.
 */
function fixture(changes = {}) {
  const data = {
    user: { id: 1 },
    [base]: { id: 1485387827, full_name: 'aryan-mann/side-labs', owner: { id: 1 }, permissions: { admin: true } },
    [`${base}/collaborators`]: [{ id: 1, permissions: { admin: true, push: true } }],
    [`${base}/keys`]: [{ read_only: true }],
    [`${base}/invitations`]: [],
    [`${base}/branches/main`]: { commit: { sha: target.sha } },
    [`${base}/tags`]: [],
    [`${base}/releases`]: [],
    ...changes,
  };
  /** Read the fixture and check that every list is fetched in full.
   * @param {string} path - Requested endpoint.
   * @param {boolean} list - Whether all pages are requested.
   */
  return function read(path, list = false) {
    if (!(path in data)) throw Error('Unavailable endpoint');
    assert.equal(list, Array.isArray(data[path]));
    return data[path];
  };
}

test('only the repository owner can stage a release with no other writers', () => {
  checkAccess(fixture(), target);
  assert.throws(() => checkAccess(fixture({ user: { id: 2 } }), target), /owner/);
  for (const [path, items] of [
    ['collaborators', [{ id: 1, permissions: { admin: true } }, { id: 2, permissions: { push: true } }]],
    ['invitations', [{ id: 3 }]],
    ['keys', [{ read_only: false }]],
  ]) {
    assert.throws(() => checkAccess(fixture({ [`${base}/${path}`]: items }), target), /writers|invitations/);
  }
  assert.throws(() => checkAccess(() => { throw Error('Forbidden'); }, target), /Forbidden/);
});

test('a draft must target the tested remote commit and an unused tag', () => {
  assert.throws(() => checkAccess(fixture(), { ...target, sha: 'b'.repeat(40) }), /main/);
  assert.throws(() => checkAccess(fixture({ [`${base}/tags`]: [{ name: target.tag }] }), target), /already exists/);
  assert.throws(() => checkAccess(fixture({ [`${base}/releases`]: [{ draft: true, tag_name: target.tag }] }), target), /already exists/);
  const archive = 'side-labs-meta-harness-0.0.1.tgz';
  const args = draftArgs({ ...target, name: 'meta-harness', version: '0.0.1', archive });
  assert.ok(args.includes('--draft'));
  assert.equal(args[args.indexOf('--target') + 1], target.sha);
  assert.equal(args[args.indexOf('--repo') + 1], 'github.com/aryan-mann/side-labs');
  assert.deepEqual(args.slice(-2), [archive, archive + '.sha256']);
});
