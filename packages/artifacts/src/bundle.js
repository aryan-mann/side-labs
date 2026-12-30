import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build, transform } from 'esbuild';
import { check } from './contract.js';

const here = dirname(fileURLToPath(import.meta.url));
const hash = (text) => createHash('sha256').update(text).digest('base64');
const js = (value) => JSON.stringify(value).replaceAll('<', '\\u003c');
const safeScript = (script) => script.replaceAll(/<\/script/gi, '<\\/script');
const base = {
  bundle: true,
  minify: true,
  target: 'es2022',
  platform: 'browser',
  write: false,
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' },
};
export async function bundle(entry, modules, format = 'iife') {
  const result = await build({
    ...base,
    format,
    entryPoints: [join(here, entry)],
    plugins: [
      {
        name: 'artifact-modules',
        setup(ctx) {
          ctx.onResolve({ filter: /^(runtime:|embedded:)/ }, ({ path }) => ({ path, namespace: 'artifact' }));
          ctx.onLoad({ filter: /.*/, namespace: 'artifact' }, ({ path }) => ({
            contents: modules[path],
            loader: 'js',
            resolveDir: here,
          }));
        },
      },
    ],
  });
  return result.outputFiles[0].text;
}
async function checkInstalledLibrary(location, lib) {
  check(isAbsolute(location), 'Only installed browser libraries are allowed.');
  for (let dir = dirname(location); dirname(dir) !== dir; dir = dirname(dir)) {
    let pkg;
    try {
      pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!pkg.name) continue;
    check(
      pkg.version === lib.version && pkg.name === lib.name,
      `Installed version mismatch for ${lib.name}.`,
    );
    return;
  }
  throw new Error(`Cannot verify installation for ${lib.name}.`);
}
async function libraryModules(config, root, declarations, loadCdn) {
  const modules = {};
  const imports = [];
  const entries = [];
  const require = createRequire(join(resolve(root), 'package.json'));
  for (const [i, lib] of config.libraries.entries()) {
    let location;
    if (lib.type === 'import') {
      location = require.resolve(lib.name);
      await checkInstalledLibrary(location, lib);
    } else {
      check(
        typeof loadCdn === 'function',
        'Configure a build-only loadCdn(url) returning pinned single-file ESM bytes.',
      );
      const bytes = await loadCdn(declarations[i].url);
      check(
        bytes instanceof Uint8Array &&
          bytes.length <= 1024 * 1024 &&
          `sha256-${hash(bytes)}` === lib.integrity,
        `Invalid CDN integrity for ${lib.name}.`,
      );
      // Only the bytes provided by the host are available. No dependency resolution or URL fetches.
      const single = await build({
        ...base,
        format: 'esm',
        stdin: { contents: bytes, loader: 'js' },
        plugins: [
          {
            name: 'standalone-only',
            setup(ctx) {
              ctx.onResolve({ filter: /.*/ }, () => ({
                errors: [{ text: 'CDN module must be self-contained.' }],
              }));
            },
          },
        ],
      });
      location = `runtime:cdn-${i}`;
      modules[location] = single.outputFiles[0].text;
    }
    imports.push(`import * as lib${i} from ${js(location)};`);
    entries.push(`${js(lib.name)}:Object.freeze({ ...lib${i}, __esModule:true })`);
  }
  modules['runtime:modules'] =
    `${imports.join('\n')}\nexport const sdkConfig = ${js({ theme: config.theme, plugins: config.plugins.map(({ kind, name, methods }) => ({ kind, name, methods: methods && Object.fromEntries(Object.keys(methods).map((key) => [key, true])) })) })};export const modules={${entries.join(',')}};`;
  return modules;
}
export async function buildRuntime(config, { root, libraries, loadCdn, css }) {
  const modules = await libraryModules(config, root, libraries, loadCdn);
  const worker = await bundle('artifact-worker.js', modules);
  const frame = safeScript(await bundle('frame.js', { 'embedded:worker': `export default ${js(worker)};` }));
  const frameHash = `sha256-${hash(frame)}`;
  const restrictions = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ];
  const inner = [...restrictions, `script-src '${frameHash}'`, 'worker-src blob:'].join('; ');
  const theme = config.theme;
  check(typeof css === 'string' && !/<\/style/i.test(css), 'Expected trusted frame CSS.');
  const frameHTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${inner}"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Artifact</title><style>body{margin:0;font:16px system-ui;color:${theme.ink};background:${theme.background};accent-color:${theme.accent}}[hidden]{display:none!important}[data-artifact-highlight]{outline:2px solid #2563eb;outline-offset:-2px}${css}</style></head><body><div id="surface"></div><script>${frame}</script></body></html>`;
  const source = await bundle(
    'client.js',
    { 'runtime:client': `export const frameHTML = ${js(frameHTML)};export const config = ${js(config)};` },
    'esm',
  );
  const revision = createHash('sha256').update(source).digest('hex').slice(0, 24);
  const hostRules = config.plugins.some((p) => p.kind === 'extension' || p.provider === 'cloudflare')
    ? restrictions.map((rule) => (rule === "connect-src 'none'" ? "connect-src 'self'" : rule))
    : restrictions;
  const csp = [
    ...hostRules,
    "style-src-elem 'self' 'unsafe-inline'",
    `script-src 'self' '${frameHash}'`,
    "worker-src 'self' blob:",
    "frame-src 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return Object.freeze({ source, revision, csp, frameHash });
}

export async function standaloneHTML(bundle, pkg, binding) {
  // Package data is base64, separate from trusted host JS, never inserted into markup as code.
  const payload = Buffer.from(JSON.stringify({ pkg, binding })).toString('base64');
  const { code } = await transform(bundle.source, {
    format: 'iife',
    globalName: 'ArtifactHost',
    target: 'es2022',
    legalComments: 'inline',
  });
  const bootstrap = `const {pkg,binding} = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(document.querySelector('template').content.textContent.trim()),c => c.charCodeAt(0))));
  const status=document.querySelector('p');
  const select=document.querySelector('select');
  const people=__contract.plugins.find(p=>p.kind==='identity')?.profiles ?? [];
  select.closest('label').hidden=!binding.grants.identity;
  for(const person of people) select.add(new Option(person.name,person.id));
  let session;
  function run(){session?.dispose();status.textContent='Opening…';
    try { session=__mount(document.querySelector('main'),pkg,{...binding,profile:select.value,
      onReady:()=>status.textContent='Local demo · This browser only',onError:message=>status.textContent=message}); }
    catch(error){status.textContent=error.message;}}
  select.onchange=run;run();`;
  const jsCode =
    safeScript(code) + '\nconst {mount: __mount,contract: __contract}=ArtifactHost;\n' + bootstrap;
  const csp = `default-src 'none'; script-src 'sha256-${hash(jsCode)}' '${bundle.frameHash}'; worker-src blob:; frame-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>Artifact · local demo</title><style>body{margin:0;background:#f7f6f1;color:#273022;font:14px system-ui}header{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 16px}p{margin:0}select{font:inherit}iframe{width:100%;border:0;height:calc(100dvh - 75px)}</style></head><body><header><label>Demo profile <select></select></label><p role="status"></p></header><main></main><template>${payload}</template><script type="module">${jsCode}</script></body></html>`;
}
