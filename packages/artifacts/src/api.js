// This entry point is also usable in a Worker: no esbuild, TypeScript, or Node APIs.
import { fields, record, check, token, validateAccess, validateConfig, publicPrincipal } from './contract.js';
import { privateMethods } from './plugins.js';
import { cloudBinding } from './cloud-kv.js';

const json = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
async function body(request) {
  const reader = request.body?.getReader();
  if (!reader) return;
  let text = '',
    bytes = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 40_960) {
        await reader.cancel();
        return;
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    return;
  }
}
export function createAPI({ plugins = [] } = {}) {
  const config = validateConfig({ plugins });
  const handlers = new Map();
  let cloud;
  for (const plugin of plugins) {
    if (plugin.kind === 'extension') handlers.set(plugin.name, privateMethods(plugin));
    if (plugin.kind === 'kv' && plugin.provider === 'cloudflare') cloud = cloudBinding(plugin);
  }
  return async function serveAPI(request, scope) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
      return json({ error: 'Expected JSON.' }, 415);
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return json({ error: 'Origin not allowed.' }, 403);
    const data = await body(request);
    if (
      !fields(data, ['plugin', 'method', 'args']) ||
      !token(data.plugin) ||
      typeof data.method !== 'string' ||
      !record(data.args) ||
      JSON.stringify(data.args).length > 10_240
    )
      return json({ error: 'Invalid call.' }, 400);
    let context, grants;
    try {
      // Only the trusted caller of serveAPI chooses this binding. Never infer it from posted fields.
      const { artifactId, environment, principal, profile } = scope;
      check(token(artifactId) && token(environment), 'Missing binding.');
      grants = validateAccess(config, scope.grants);
      let actor;
      if (grants.identity) {
        const identity = config.plugins.find((p) => p.kind === 'identity');
        actor =
          identity.provider === 'host'
            ? publicPrincipal(principal)
            : identity.profiles.find((p) => p.id === profile);
        check(actor, 'Identity required.');
      }
      context = Object.freeze({ artifactId, environment, profile: actor, signal: request.signal });
    } catch {
      return json({ error: 'Invalid or missing host scope.' }, 403);
    }
    if (request.signal.aborted) return json({ error: 'Cancelled.' }, 408);
    try {
      if (data.plugin === 'kv' && cloud && grants.kv)
        return await cloud(data.method, data.args, context, grants.kv, json);
      if (!Object.hasOwn(grants.methods, data.plugin) || !grants.methods[data.plugin].includes(data.method))
        return json({ error: 'Method not granted.' }, 403);
      const entry = handlers.get(data.plugin)?.[data.method];
      if (!entry) return json({ error: 'Method not registered.' }, 403);
      const parsed = await entry.input.safeParseAsync(data.args);
      if (!parsed.success) return json({ error: 'Invalid method arguments.' }, 400);
      if (request.signal.aborted) return json({ error: 'Cancelled.' }, 408);
      const result = await entry.handler(parsed.data, context);
      const output = await entry.output.safeParseAsync(result);
      if (!output.success || JSON.stringify(output.data).length > 16_384)
        return json({ error: 'Invalid method result.' }, 502);
      return json({ value: output.data });
    } catch {
      return json({ error: 'Host method failed.' }, 502);
    }
  };
}
