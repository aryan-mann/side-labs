import { appendFile, readFile, copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'

// An allowlist keeps local files, test data and the private preview out of Pages.
const output = resolve('release/pages')
await rm(output, { recursive: true, force: true })
await mkdir(output + '/images', { recursive: true })
await writeFile(output + '/.nojekyll', '')
const files = ['index.html', 'site.css', 'site.js', 'images/icon.svg', 'images/layers.svg', 'images/social-preview.png']
await Promise.all(files.map(file => copyFile('docs/' + file, output + '/' + file)))

for (const [id, root] of Object.entries({
  'block-editor': 'apps/block-editor-demo',
  'annotate': 'apps/annotate-demo',
  'meta-harness': 'packages/meta-harness/examples/browser',
})) {
  await build({
    configFile: false,
    root,
    base: '/side-labs/' + id + '/',
    publicDir: false,
    build: {
      emptyOutDir: true,
      target: 'es2022',
      outDir: output + '/' + id,
      license: { fileName: 'licenses.txt' },
    },
  })
}

await Promise.all([
  ...['dunes', 'pines', 'coast'].map(name => {
    const path = '/assets/demo-' + name + '.svg'
    return copyFile('apps/block-editor-demo/public' + path, output + '/block-editor' + path)
  }),
  copyFile('apps/annotate-demo/public/pen-practice.pdf', output + '/annotate/pen-practice.pdf'),
])

// Pi's published packages declare MIT but omit the monorepo's license text.
await appendFile(output + '/meta-harness/licenses.txt', '\n' + await readFile('docs/pi-notice.txt', 'utf8'))
