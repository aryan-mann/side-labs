import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildRunner } from '@side-labs/artifacts/runner';

const storage = process.argv.includes('--storage');
const browser = process.argv.includes('--browser');
const directory = browser ? 'dist/runner-browser' : storage ? 'dist/runner-storage' : 'dist/runner';
const files = await buildRunner({ storage, browserStorage: browser });
await mkdir(directory, { recursive: true });
for (const [name, contents] of Object.entries(files)) await writeFile(join(directory, name), contents);
console.log(`Static preview ready in ${directory}. Apply headers.json to runner.html only.`);
