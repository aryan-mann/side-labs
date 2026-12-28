import { check, fields, token, validateAccess, publicPrincipal } from './contract.js';
import { bindHostKV } from './host-kv.js';
const KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export function createBridge(
  config,
  {
    storage,
    artifactId,
    environment,
    profile,
    principal,
    grants,
    actions = {},
    signal,
    api,
    hostKV,
    browserStore,
    globalKeys,
  },
) {
  check(token(artifactId) && token(environment), 'Invalid host scope.');
  const access = validateAccess(config, grants ?? {});
  const identity = config.plugins.find((p) => p.kind === 'identity');
  const actor = !access.identity
    ? undefined
    : identity.provider === 'host'
      ? publicPrincipal(principal)
      : identity.profiles.find((p) => p.id === profile);
  check(!access.identity || actor, 'Unknown demo profile.');
  const kv = config.plugins.find((p) => p.kind === 'kv');
  const partition = access.kv?.scope === 'personal' ? actor.id : 'shared';
  const path = `${kv?.namespace}:v1:kv:${environment}:${artifactId}:${partition}`;
  for (const name of access.actions)
    check(
      Object.hasOwn(actions, name) && typeof actions[name] === 'function',
      `No host binding for ${name}.`,
    );
  const context = Object.freeze({
    artifactId,
    environment,
    profile: access.identity ? actor : undefined,
    signal,
  });
  const localBrowser = access.browserStorage ? bindHostKV(browserStore) : null;
  const callbackKV = access.kv && kv?.provider === 'callback' ? bindHostKV(hostKV, globalKeys) : null;
  const remoteKV = access.kv && kv?.provider === 'cloudflare';
  if (remoteKV || Object.keys(access.methods).length) {
    check(
      typeof api === 'string' && /^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(api),
      'Missing same-origin host API route.',
    );
  }
  async function call(plugin, method, args) {
    const response = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plugin, method, args }),
      redirect: 'error',
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(12_000)]),
    });
    if (!response.ok) throw new Error('Host operation rejected.');
    const result = await response.json();
    check(
      fields(result, ['value']) && JSON.stringify(result.value).length <= 65_536,
      'Invalid host response.',
    );
    return result.value;
  }
  return (input) => {
    const id = input?.id;
    if (!Number.isSafeInteger(id) || id < 1 || signal?.aborted) return null;
    const ok = (value) => ({ type: 'result', id, ok: true, value });
    const fail = (error) => ({ type: 'result', id, ok: false, error });
    try {
      const base = ['type', 'id', 'method'];
      check(input.type === 'rpc', 'Invalid request.');
      if (input.method === 'identity') {
        check(access.identity && fields(input, base), 'Identity not granted.');
        return ok(actor);
      }
      if (input.method === 'invoke') {
        check(
          fields(input, [...base, 'plugin', 'operation', 'json']) &&
            token(input.plugin) &&
            Object.hasOwn(access.methods, input.plugin) &&
            access.methods[input.plugin].includes(input.operation),
          'Method not granted.',
        );
        check(typeof input.json === 'string' && input.json.length <= 8192, 'Invalid method arguments.');
        let args;
        try {
          args = JSON.parse(input.json);
        } catch {
          return fail('Invalid method arguments.');
        }
        if (!args || Object.getPrototypeOf(args) !== Object.prototype)
          return fail('Expected object arguments.');
        return call(input.plugin, input.operation, args)
          .then((value) => ok(JSON.stringify(value)))
          .catch(() => fail('Host operation rejected.'));
      }
      if (input.method === 'action') {
        check(
          fields(input, [...base, 'name', 'json']) && access.actions.includes(input.name),
          'Action not granted.',
        );
        const { parameters } = config.plugins.find((p) => p.name === input.name);
        check(typeof input.json === 'string' && input.json.length <= 2048, 'Invalid action arguments.');
        let args;
        try {
          args = JSON.parse(input.json);
        } catch {
          return fail('Invalid action arguments.');
        }
        check(
          fields(args, Object.keys(parameters)) &&
            Object.entries(parameters).every(
              ([key, type]) => typeof args[key] === type && (type !== 'number' || Number.isFinite(args[key])),
            ),
          'Invalid action arguments.',
        );
        return Promise.resolve()
          .then(() => {
            if (signal?.aborted) throw new Error();
            return actions[input.name](args, context);
          })
          .then((value) => {
            const json = JSON.stringify(value);
            check(json && json.length <= 8192, 'Invalid result.');
            return ok(json);
          })
          .catch(() => fail('Host action failed.'));
      }
      if (['browser.get', 'browser.set', 'browser.delete'].includes(input.method)) {
        const set = input.method === 'browser.set';
        check(
          localBrowser && fields(input, set ? [...base, 'key', 'json'] : [...base, 'key']),
          'Browser storage not granted.',
        );
        const request = {
          method: input.method.slice(8),
          key: input.key,
          ...(set ? { json: input.json } : {}),
        };
        return localBrowser(request, signal).then(ok, (e) => fail(e.message));
      }
      check(access.kv && ['kv.get', 'kv.set', 'kv.delete'].includes(input.method), 'Unknown capability.');
      const set = input.method === 'kv.set';
      check(
        fields(input, set ? [...base, 'key', 'json'] : [...base, 'key']) &&
          typeof input.key === 'string' &&
          KEY.test(input.key),
        'Invalid KV request.',
      );
      const writers = access.kv.writers;
      check(
        input.method === 'kv.get' || writers === 'all' || writers.includes(actor?.id),
        actor?.demo ? 'This demo profile has view-only access.' : 'View-only access.',
      );
      if (set) {
        check(
          typeof input.json === 'string' && input.json.length <= kv.maxValue,
          'KV value exceeds the configured limit.',
        );
        try {
          JSON.parse(input.json);
        } catch {
          return fail('Invalid JSON value.');
        }
      }
      if (callbackKV) {
        const request = {
          method: input.method.slice(3),
          key: input.key,
          ...(set ? { json: input.json } : {}),
        };
        return callbackKV(request, signal).then(ok, (e) => fail(e.message));
      }
      if (remoteKV) {
        const args = set ? { key: input.key, json: input.json } : { key: input.key };
        return call('kv', input.method.slice(3), args)
          .then(ok)
          .catch(() => fail('Storage request failed.'));
      }
      let data;
      try {
        data = Object.assign(Object.create(null), JSON.parse(storage.getItem(path) ?? '{}'));
      } catch {
        return fail('Local storage is unavailable.');
      }
      if (input.method === 'kv.get')
        return ok({ found: Object.hasOwn(data, input.key), json: data[input.key] ?? null });
      if (set) {
        check(
          Object.hasOwn(data, input.key) || Object.keys(data).length < kv.maxKeys,
          'This scope has reached its key limit.',
        );
        data[input.key] = input.json;
      } else delete data[input.key];
      try {
        storage.setItem(path, JSON.stringify(data));
      } catch {
        return fail('Unable to save to local storage.');
      }
      return ok(null);
    } catch (error) {
      return fail(error.message);
    }
  };
}

export { MAX_KEYS, MAX_VALUE } from './contract.js';
