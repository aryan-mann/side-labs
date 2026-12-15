import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = 'aryan-mann/side-labs';
const packages = ['annotate', 'block-editor', 'meta-harness'];

/** Read a GitHub resource. Paginate lists so later entries cannot bypass access checks.
 * @param {string} path - GitHub REST resource.
 * @param {boolean} list - Whether to combine all pages of an array response.
 */
function github(path, list = false) {
  const args = ['api', '--hostname', 'github.com', path];
  if (list) args.push('--paginate', '--slurp');
  const result = JSON.parse(execFileSync('gh', args, { encoding: 'utf8' }));
  return list ? result.flat() : result;
}

/** Verify the owner, repository and write access before staging an official draft.
 * @param {Function} read - GitHub REST reader, replaceable in offline tests.
 * @param {{sha: string, tag: string}} [candidate] - Optional release target to check.
 */
export function checkAccess(read, candidate) {
  const base = `repos/${repo}`;
  const user = read('user');
  const project = read(base);
  if (project.id !== 1485387827 || project.full_name !== repo || project.owner.id !== user.id ||
      !project.permissions?.admin) throw Error('Sign in to github.com as the Side Labs owner.');
  const writers = read(`${base}/collaborators`, true);
  if (!writers.some(member => member.id === user.id && member.permissions?.admin) ||
      writers.some(member => member.id !== user.id && member.permissions?.push !== false)) {
    throw Error('Check repository writers. Only the owner should have write access.');
  }
  if (read(`${base}/invitations`, true).length || read(`${base}/keys`, true).some(key => !key.read_only)) {
    throw Error('Review pending invitations and write-enabled deploy keys.');
  }
  if (!candidate) return;
  if (read(`${base}/branches/main`).commit.sha !== candidate.sha) throw Error('HEAD must match GitHub main.');
  if (read(`${base}/tags`, true).some(tag => tag.name === candidate.tag) ||
      read(`${base}/releases`, true).some(release => release.tag_name === candidate.tag)) {
    throw Error(`${candidate.tag} already exists. Review the existing tag or draft.`);
  }
}

/** Read Git state without modifying the checkout.
 * @param {...string} args - Git subcommand and its arguments.
 */
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

/** Refuse an official draft from a different commit, a branch or local edits.
 * @param {string} sha - Commit being tested.
 */
function checkCheckout(sha) {
  if (git('branch', '--show-current') !== 'main' || git('rev-parse', 'HEAD') !== sha ||
      git('status', '--porcelain', '--untracked-files=all')) throw Error('Drafts require a clean main checkout.');
}

/** Construct the draft-only GitHub CLI invocation. Publishing remains a manual step.
 * @param {{name:string,version:string,tag:string,sha:string,archive:string}} candidate - Checked package and assets.
 */
export function draftArgs({ name, version, tag, sha, archive }) {
  return ['release', 'create', tag, '--repo', `github.com/${repo}`, '--draft', '--target', sha,
    '--title', `@side-labs/${name} ${version}`, '--notes', `Built from ${sha}.`, archive, `${archive}.sha256`];
}

/** Build the selected package and hash the exact archive that passed the local checks.
 * @param {string} name - Library directory from the package allowlist.
 * @param {boolean} draft - Whether to upload an unpublished GitHub draft.
 */
function prepare(name, draft) {
  const folder = `packages/${name}`;
  const manifest = JSON.parse(readFileSync(`${folder}/package.json`, 'utf8'));
  const { version } = manifest;
  if (manifest.name !== `@side-labs/${name}` || !manifest.private || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw Error('Expected a private Side Labs package with a stable version.');
  }
  const sha = git('rev-parse', 'HEAD');
  const tag = `${name}-v${version}`;
  if (draft) {
    checkCheckout(sha);
    checkAccess(github, { sha, tag });
  }

  // TypeScript leaves output from deleted modules behind on incremental builds.
  rmSync(`${folder}/dist`, { recursive: true, force: true });
  execFileSync('pnpm', ['run', 'accept'], { stdio: 'inherit' });
  mkdirSync('release', { recursive: true });
  const output = mkdtempSync(resolve('release', `${tag}-`));
  const filename = `side-labs-${name}-${version}.tgz`;
  const archive = resolve(output, filename);
  execFileSync('pnpm', ['--dir', folder, 'pack', '--ignore-scripts', '--pack-destination', output], { stdio: 'inherit' });
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(`${archive}.sha256`, `${digest}  ${filename}\n`);
  console.log(`${archive}\nSHA-256  ${digest}`);
  if (draft) {
    checkCheckout(sha);
    checkAccess(github, { sha, tag });
    execFileSync('gh', draftArgs({ name, version, tag, sha, archive }), { stdio: 'inherit' });
  }
}

if (import.meta.main) {
  const [action, name, ...extra] = process.argv.slice(2);
  try {
    if (action === 'check' && !name) {
      checkAccess(github);
      console.log('Owner confirmed. No other writers, invites or writable deploy keys. Review app and token permissions separately.');
    } else if (['prepare', 'draft'].includes(action) && packages.includes(name) && !extra.length) {
      prepare(name, action === 'draft');
    } else {
      throw Error('Use pnpm run release:check or release:prepare / release:draft with one of ' + packages.join(', '));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
