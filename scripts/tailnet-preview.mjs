import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';

const port = Number(process.argv[2] ?? 8450);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Expected a dedicated HTTPS port from 1024 to 65535.');
function tailscaleJSON(args) {
  return JSON.parse(execFileSync('tailscale', args, { encoding: 'utf8' }).trim() || '{}');
}
const status = tailscaleJSON(['status', '--json']);
const login = status.User?.[status.Self?.UserID]?.LoginName;
const host = status.Self?.DNSName?.replace(/\.$/, '');
if (status.BackendState !== 'Running' || !host || !login) throw new Error('An active user-owned Tailscale node with MagicDNS is required.');
const serve = tailscaleJSON(['serve', 'status', '--json']);
const configurations = [serve, ...Object.values(serve.Foreground ?? {})];
const usesPort = config => config.TCP?.[port] || [config.Web, config.AllowFunnel].some(entries => Object.keys(entries ?? {}).some(key => key.endsWith(`:${port}`)));
if (configurations.some(usesPort)) {
  throw new Error(`Port ${port} is already assigned to Tailscale Serve or Funnel; choose a different port.`);
}
const dist = new URL('../dist-demo/', import.meta.url);
const types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const files = new Map([['/', { type: 'text/html; charset=utf-8', data: await readFile(new URL('index.html', dist)) }]]);
for (const name of await readdir(new URL('assets/', dist))) {
  const ext = name.slice(name.lastIndexOf('.'));
  if (!Object.hasOwn(types, ext) || !/^[\w.-]+$/.test(name)) continue;
  if (ext === '.svg' && !/^demo-[a-z]+\.svg$/.test(name)) continue;
  files.set(`/assets/${name}`, { type: types[ext], data: await readFile(new URL(`assets/${name}`, dist)) });
}

const server = createServer((req, res) => {
  // Serve strips incoming identity headers and sets its own for authenticated
  // tailnet clients. The origin listens only on loopback, never the LAN.
  if (req.headers['tailscale-user-login'] !== login) { res.writeHead(403).end('This preview is private to the Tailscale node owner.'); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
  const asset = files.get((req.url ?? '').split('?')[0]);
  if (!asset) { res.writeHead(404).end(); return; }
  res.writeHead(200, {
    'Content-Type': asset.type, 'Content-Length': asset.data.length,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' https:; media-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(req.method === 'GET' ? asset.data : undefined);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const proxy = spawn('tailscale', ['serve', `--https=${port}`, origin], { stdio: ['ignore', 'inherit', 'inherit'] });
proxy.once('error', () => { console.error('Could not start Tailscale Serve.'); server.close(); process.exitCode = 1; });
proxy.once('exit', code => { server.close(); process.exitCode = code ?? 0; });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { proxy.kill('SIGINT'); server.close(); });
