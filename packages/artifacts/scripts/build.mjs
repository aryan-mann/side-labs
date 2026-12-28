// Preserve the ESM module graph. esbuild needs these files as separate worker entry points at host build time.
import { cp, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
for (const dir of ['', 'runner']) {
  await mkdir(join('dist', dir), { recursive: true });
  for (const file of await readdir(join('src', dir))) {
    if (/^[\w-]+\.(?:js|d\.ts)$/.test(file)) await cp(join('src', dir, file), join('dist', dir, file));
  }
}
