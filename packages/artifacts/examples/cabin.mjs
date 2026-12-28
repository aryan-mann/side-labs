import { readFile, writeFile } from 'node:fs/promises';
import { AppRuntime, LocalDBKeyValueStorage } from '@side-labs/artifacts';

const runtime = AppRuntime({ plugins: [LocalDBKeyValueStorage()] });
const guide = runtime.generateDocs({ mode: 'single' }).files['index.md'];

// A live agent reads the guide and returns TSX. This offline example uses the saved reply.
const source = await readFile(new URL('./Cabin.artifact.tsx', import.meta.url), 'utf8');
const app = runtime.buildArtifact({
  source,
  requires: { kv: { scope: 'shared', writers: 'all' } },
});

// The host independently approves local writes for this demo, not arbitrary agent requests.
const html = await runtime.exportHTML(app, {
  artifactId: 'cabin',
  grants: { kv: { scope: 'shared', writers: 'all' } },
});

await writeFile(new URL('../dist/cabin-guide.md', import.meta.url), guide);
await writeFile(new URL('../dist/cabin.html', import.meta.url), html);
console.log('Open packages/artifacts/dist/cabin.html in Chromium. The agent guide is beside it.');
