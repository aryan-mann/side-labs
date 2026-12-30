import { build } from 'esbuild';
import { buildRunner } from '@side-labs/artifacts/runner';
import { mkdir, readFile, readdir, writeFile, copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// A single matched set. Only trusted, prebuilt files go into the browser directory.
const dir = 'dist/browser';
await mkdir(dir, { recursive: true });
const files = await buildRunner({ edgeToEdge: true });
for (const [name, content] of Object.entries(files)) {
  await writeFile(`${['artifacts.d.ts', 'builder.md'].includes(name) ? 'dist' : dir}/${name}`, content);
}
for (const name of await readdir('src/editor')) {
  if (name.endsWith('.css')) await copyFile(`src/editor/${name}`, `dist/editor/${name}`);
}
await build({
  stdin: {
    contents: `import { mount } from './src/mount.tsx';
      import { runPreview } from './parent.mjs';
      export function mountEditor(container, props) { return mount(container, props, runPreview); }`,
    resolveDir: process.cwd(),
  },
  outfile: `${dir}/editor.mjs`, bundle: true, platform: 'browser', format: 'esm',
  target: 'es2022', jsx: 'automatic', minify: true, legalComments: 'inline',
  external: ['./parent.mjs'], define: { 'process.env.NODE_ENV': '"production"' },
});

// Keep package notices with copied browser assets even outside npm installations.
const req = createRequire(import.meta.url);
const artifactReq = createRequire(import.meta.resolve('@side-labs/artifacts/runner'));
const reactDOMReq = createRequire(req.resolve('react-dom'));
const notices = [];
for (const [name, from] of [['react',req], ['react-dom',req], ['react-reconciler',artifactReq],
  ['scheduler',reactDOMReq], ['typescript',req], ['zod',artifactReq]]) {
  const manifest = from.resolve(`${name}/package.json`);
  const { version } = JSON.parse(await readFile(manifest, 'utf8'));
  notices.push(`${name} ${version}`);
  for (const filename of name === 'typescript' ? ['LICENSE.txt','ThirdPartyNoticeText.txt'] : ['LICENSE']) {
    notices.push(await readFile(join(dirname(manifest), filename), 'utf8'));
  }
}
await writeFile(`${dir}/LICENSES.txt`, notices.join('\n\n'));
