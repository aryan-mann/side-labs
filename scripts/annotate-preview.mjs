import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { openStore } from '../apps/annotate-demo/store.mjs';

const [, , file, database, rawPort = '8452'] = process.argv;
const port = Number(rawPort);
if (!file || !database || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Usage: node scripts/annotate-preview.mjs input.pdf data.sqlite [https-port]');
}
const query = args => JSON.parse(execFileSync('tailscale', [...args, '--json'], { encoding: 'utf8' }) || '{}');
const status = query(['status']);
const login = status.User?.[status.Self?.UserID]?.LoginName;
const host = status.Self?.DNSName?.replace(/\.$/, '');
if (!host || !login || status.BackendState !== 'Running') throw new Error('Tailscale owner unavailable');
const config = query(['serve', 'status']);
for (const c of [config, ...Object.values(config.Foreground ?? {})]) {
  if (c.TCP?.[port] || [c.Web, c.AllowFunnel].some(map => Object.keys(map ?? {}).some(k => k.endsWith(':' + port)))) {
    throw new Error('Tailscale port already in use');
  }
}
const origin = 'https://' + host + ':' + port;
const dist = new URL('../dist-demo/annotate/', import.meta.url);
const pdf = await readFile(file);
if (!pdf.subarray(0, 1024).includes('%PDF-')) throw new Error('Expected a PDF');
const documentId = createHash('sha256').update(pdf).digest('hex');
const index = (await readFile(new URL('index.html', dist), 'utf8')).replace('<head>', '<head><meta name="annotate-mode" content="sqlite">');
if (!index.includes('annotate-mode')) throw new Error('Missing host head');
const assets = new Map([
  ['/', ['text/html; charset=utf-8', Buffer.from(index)]],
  ['/document.pdf', ['application/pdf', pdf]],
]);
const assetTypes = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
for (const name of await readdir(new URL('assets/', dist))) {
  const type = assetTypes[extname(name)];
  if (!type || !/^[\w.-]+$/.test(name)) continue;
  assets.set('/annotate/assets/' + name, [type, await readFile(new URL('assets/' + name, dist))]);
}
process.umask(0o077);
await mkdir(dirname(resolve(database)), { recursive: true, mode: 0o700 });
const store = openStore(database, documentId);
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' blob: data:; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  if (req.headers['tailscale-user-login'] !== login) return res.writeHead(403).end();
  try {
    const path = req.url.split('?')[0];
    if (path === '/api/notes') {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET') return res.end(JSON.stringify({ ...store.load(), name: basename(file) }));
      if (req.method !== 'PUT') return res.writeHead(405).end();
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return res.writeHead(403).end();
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 4 * 1024 * 1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return res.writeHead(400).end(); }
      const code = store.save(body);
      return res.writeHead(code).end(code === 200 ? JSON.stringify({ revision: body.revision + 1 }) : undefined);
    }
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
    const asset = assets.get(path);
    if (!asset) return res.writeHead(404).end();
    const [type, data] = asset;
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.byteLength });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(500).end();
  }
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const child = spawn('tailscale', ['serve', '--https=' + port, 'http://127.0.0.1:' + server.address().port],
  { stdio: ['ignore', 'inherit', 'inherit'] });
function stop(code) {
  server.close(() => store.close());
  process.exitCode = code ?? 0;
}
child.once('error', () => stop(1));
child.once('exit', stop);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => child.kill('SIGINT'));
