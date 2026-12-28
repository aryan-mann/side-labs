import { readFile, writeFile } from 'node:fs/promises';
import { AppRuntime } from '@side-labs/artifacts';

// The host reads the component as text. It never imports or evaluates the TSX.
const source = await readFile(new URL('./Counter.artifact.tsx', import.meta.url), 'utf8');
const runtime = AppRuntime();
const counter = runtime.buildArtifact({ source });
const html = await runtime.exportHTML(counter, { artifactId: 'counter' });

await writeFile(new URL('../dist/counter.html', import.meta.url), html);
console.log('Open packages/artifacts/dist/counter.html in a browser. Click the button to count.');
