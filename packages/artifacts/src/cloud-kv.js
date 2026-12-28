import { check, fields, freeze, token, MAX_VALUE } from './contract.js';
const bindings = new WeakMap();
export function CloudflareKV({ binding, namespace = 'artifacts', maxValue = MAX_VALUE } = {}) {
  check(
    binding === undefined ||
      (binding && ['get', 'put', 'delete'].every((k) => typeof binding[k] === 'function')),
    'A Workers KV namespace binding is required.',
  );
  check(
    token(namespace) && Number.isInteger(maxValue) && maxValue > 0 && maxValue <= MAX_VALUE,
    'Invalid Workers KV configuration.',
  );
  const spec = freeze({ kind: 'kv', provider: 'cloudflare', namespace, maxValue, consistency: 'eventual' });
  if (binding) bindings.set(spec, binding);
  return spec;
}
export function cloudBinding(plugin) {
  const binding = bindings.get(plugin);
  if (!binding) return undefined; // build-only target; its API cannot serve storage
  return async (method, args, ctx, access, json) => {
    const write = method === 'set';
    if (
      !['get', 'set', 'delete'].includes(method) ||
      !fields(args, write ? ['key', 'json'] : ['key']) ||
      typeof args.key !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(args.key)
    )
      return json({ error: 'Invalid KV call.' }, 400);
    if (method !== 'get' && access.writers !== 'all' && !access.writers.includes(ctx.profile?.id))
      return json({ error: 'View-only access.' }, 403);
    const partition = access.scope === 'personal' ? ctx.profile.id : 'shared';
    const key = `${plugin.namespace}:v1:${ctx.environment}:${ctx.artifactId}:${partition}:${args.key}`;
    if (method === 'get') {
      const value = await binding.get(key);
      if (value !== null && (typeof value !== 'string' || value.length > plugin.maxValue))
        return json({ error: 'Invalid stored value.' }, 502);
      return json({ value: { found: value !== null, json: value } });
    }
    if (write) {
      if (typeof args.json !== 'string' || args.json.length > plugin.maxValue)
        return json({ error: 'Invalid value.' }, 400);
      try {
        JSON.parse(args.json);
      } catch {
        return json({ error: 'Invalid JSON.' }, 400);
      }
      await binding.put(key, args.json);
    } else await binding.delete(key);
    return json({ value: null });
  };
}
