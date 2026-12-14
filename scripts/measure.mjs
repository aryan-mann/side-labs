import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { build } from 'esbuild';
const root = new URL('../', import.meta.url);
const KiB = n => (n / 1024).toFixed(2);
function sizes(label, data) {
  console.log(`${label.padEnd(43)} ${KiB(data.length).padStart(8)} ${KiB(gzipSync(data).length).padStart(8)} ${KiB(brotliCompressSync(data).length).padStart(8)}`);
}
async function bundle(label, file, external = []) {
  const out = await build({ entryPoints: [fileURLToPath(new URL(file, root))], external, bundle: true, minify: true, write: false,
    platform: 'browser', target: 'es2022', format: 'esm', legalComments: 'none', define: { 'process.env.NODE_ENV': '"production"' } });
  sizes(label, out.outputFiles[0].contents);
}
console.log('KiB (1024 bytes)                                raw     gzip   brotli');
await bundle('Annotate core (excluding PDF.js)', 'packages/annotate/dist/index.js', ['pdfjs-dist']);
await bundle('Annotate React (excluding peers)', 'packages/annotate/dist/react.js', ['react', 'pdfjs-dist']);
await bundle('Annotate ink (incl. perfect-freehand)', 'packages/annotate/dist/ink.js');
sizes('Annotate stylesheet', await readFile(new URL('packages/annotate/dist/style.css', root)));
await bundle('Package editor entry (standalone JS)', 'packages/block-editor/dist/index.js');
await bundle('Package read-only entry (standalone JS)', 'packages/block-editor/dist/document.js');
await bundle('Optional media entry (standalone JS)', 'packages/block-editor/dist/media.js');
sizes('Optional media stylesheet', await readFile(new URL('packages/block-editor/dist/media.css', root)));
for (const layer of ['content.css', 'editor.css', 'theme.css', 'style.css']) {
  sizes(`Package ${layer}`, await readFile(new URL(`packages/block-editor/dist/${layer}`, root)));
}
const assetRoot = new URL('dist-demo/assets/', root);
for (const file of (await readdir(assetRoot)).sort()) sizes(`Demo ${file}`, await readFile(new URL(file, assetRoot)));
sizes('Demo index.html', await readFile(new URL('dist-demo/index.html', root)));
if (process.argv.includes('--architecture')) {
  await bundle('Foundation fixture: direct ProseMirror', 'scripts/architecture/direct.mjs');
  await bundle('Foundation fixture: Tiptap Core', 'scripts/architecture/tiptap.mjs');
}
