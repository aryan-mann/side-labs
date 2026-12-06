import { copyFile, readFile, writeFile } from 'node:fs/promises';
const layers = ['content.css', 'editor.css', 'theme.css'];
const source = name => new URL(`../src/${name}`, import.meta.url);
const output = name => new URL(`../dist/${name}`, import.meta.url);
await Promise.all([...layers, 'media.css'].map(name => copyFile(source(name), output(name))));
await writeFile(output('style.css'), (await Promise.all(layers.map(name => readFile(source(name), 'utf8')))).join('\n'));
