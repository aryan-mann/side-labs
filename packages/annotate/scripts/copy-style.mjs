import { copyFile, writeFile } from 'node:fs/promises';

const dist = new URL('../dist/', import.meta.url);
await copyFile(new URL('../src/style.css', import.meta.url), new URL('style.css', dist));
// Allow strict TypeScript consumers to import the stylesheet for its side effects.
await writeFile(new URL('style.css.d.ts', dist), 'export {};\n');
