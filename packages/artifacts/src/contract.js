// Data-only Link contract. Both node build and browser host validate it.
export const FORMAT = 'artifact/1';
export const MAX_VALUE = 8192;
export const MAX_KEYS = 32;
export const record = (value) =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
export const fields = (value, keys) =>
  record(value) && Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k));
export const token = (value) =>
  typeof value === 'string' &&
  /^[a-z][a-z0-9-]{0,47}$/.test(value) &&
  !['constructor', 'prototype'].includes(value);
export function check(condition, message) {
  if (!condition) throw new Error(message);
}
export function freeze(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}
export function HostIdentity() {
  return freeze({ kind: 'identity', provider: 'host' });
}
export function publicPrincipal(person, demo = false) {
  check(
    record(person) &&
      token(person.id) &&
      person.id !== 'shared' &&
      typeof person.name === 'string' &&
      person.name.trim() &&
      person.name.length <= 80,
    'Expected a public identity with a short stable ID and display name.',
  );
  return freeze({ id: person.id, name: person.name, demo });
}
export function DemoIdentity({ profiles = [] } = {}) {
  check(
    Array.isArray(profiles) && profiles.length > 0 && profiles.length <= 32,
    'Provide 1–32 synthetic profiles.',
  );
  const people = profiles.map((p) => publicPrincipal(p, true));
  check(new Set(people.map((p) => p.id)).size === people.length, 'Duplicate profile.');
  return freeze({ kind: 'identity', provider: 'demo', profiles: people });
}
/** A separate host binding for private browser data, never shared or remote KV. */
export function BrowserStorage() {
  return freeze({ kind: 'browserStorage', maxKeys: MAX_KEYS, maxValue: MAX_VALUE });
}
// A per-mount host callback owns the account, namespace and durable app identity.
export function HostKeyValueStorage() {
  return freeze({ kind: 'kv', provider: 'callback', maxValue: MAX_VALUE });
}
export function LocalDBKeyValueStorage({
  namespace = 'artifacts',
  maxKeys = MAX_KEYS,
  maxValue = MAX_VALUE,
} = {}) {
  check(token(namespace), 'Invalid storage namespace.');
  check(
    Number.isInteger(maxKeys) &&
      maxKeys >= 1 &&
      maxKeys <= MAX_KEYS &&
      Number.isInteger(maxValue) &&
      maxValue > 0 &&
      maxValue <= MAX_VALUE,
    'KV limits out of range.',
  );
  return freeze({ kind: 'kv', provider: 'local', namespace, maxKeys, maxValue });
}
// Trusted browser host supplies an implementation separately; never serialize a callback or its environment.
export function ReadAction({ name, description, parameters = {} }) {
  check(
    token(name) &&
      !['kv', 'identity'].includes(name) &&
      typeof description === 'string' &&
      description.length > 0 &&
      description.length <= 1500,
    'Invalid action.',
  );
  check(
    record(parameters) &&
      Object.keys(parameters).length <= 12 &&
      Object.entries(parameters).every(([k, v]) => token(k) && ['string', 'number', 'boolean'].includes(v)),
    'Invalid action parameters.',
  );
  return freeze({ kind: 'action', name, description, parameters: { ...parameters } });
}
export function validateConfig(config) {
  const { plugins = [], libraries = [], theme = {} } = config;
  check(
    Array.isArray(plugins) && Array.isArray(libraries) && record(theme),
    'Expected libraries, plugins and theme.',
  );
  const caps = plugins.map((p) => {
    if (p?.kind === 'browserStorage') return BrowserStorage();
    if (p?.kind === 'identity') return p.provider === 'host' ? HostIdentity() : DemoIdentity(p);
    if (p?.kind === 'kv' && p.provider === 'callback') return HostKeyValueStorage();
    if (p?.kind === 'kv' && p.provider === 'cloudflare') {
      check(
        token(p.namespace) && Number.isInteger(p.maxValue) && p.maxValue > 0 && p.maxValue <= MAX_VALUE,
        'Invalid cloud storage.',
      );
      return {
        kind: 'kv',
        provider: 'cloudflare',
        namespace: p.namespace,
        maxValue: p.maxValue,
        consistency: 'eventual',
      };
    }
    if (p?.kind === 'kv') return LocalDBKeyValueStorage(p);
    if (p?.kind === 'extension') {
      check(token(p.name) && p.name !== 'options' && record(p.methods) && typeof p.version === 'string', 'Invalid extension.');
      return {
        kind: 'extension',
        name: p.name,
        version: p.version,
        description: p.description,
        methods: p.methods,
      };
    }
    if (p?.kind === 'action') return ReadAction(p);
    throw new Error('Unknown plugin.');
  });
  const seen = new Set();
  for (const p of caps) {
    const name = p.name ?? p.kind;
    check(!seen.has(name), `Duplicate plugin: ${name}`);
    seen.add(name);
  }
  const names = new Set(['react', 'react/jsx-runtime', '@artifact/sdk', '@artifact/browser']);
  const libs = libraries.map((lib) => {
    check(
      record(lib) &&
        ['import', 'cdn'].includes(lib.type) &&
        typeof lib.name === 'string' &&
        /^(?:@[a-z0-9_-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(lib.name) &&
        !lib.name.startsWith('@artifacts/') &&
        !names.has(lib.name),
      'Invalid or duplicate library.',
    );
    check(
      typeof lib.version === 'string' && /^[a-zA-Z0-9.-]{1,48}$/.test(lib.version),
      `Pin a version for ${lib.name}.`,
    );
    names.add(lib.name);
    if (lib.type === 'cdn') {
      const url = new URL(lib.url);
      check(
        url.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          /^sha256-[a-zA-Z0-9+/]{43}=$/.test(lib.integrity),
        'CDN modules require an HTTPS asset URL and sha256 integrity.',
      );
    }
    check(
      lib.description === undefined ||
        (typeof lib.description === 'string' && lib.description.length <= 1500),
      'Invalid library description.',
    );
    return {
      type: lib.type,
      name: lib.name,
      version: lib.version,
      description: lib.description ?? '',
      ...(lib.type === 'cdn' ? { integrity: lib.integrity } : {}),
    };
  });
  const palette = { accent: '#33462d', background: '#f0eee3', ink: '#262b23', ...theme };
  check(
    fields(palette, ['accent', 'background', 'ink']) &&
      Object.values(palette).every((color) => typeof color === 'string' && /^#[a-fA-F0-9]{6}$/.test(color)),
    'Theme colors must be #rrggbb.',
  );
  return freeze({ format: FORMAT, libraries: libs, plugins: caps, theme: palette });
}
export function validateAccess(config, access) {
  check(
    record(access) &&
      Object.keys(access).every((key) =>
        ['identity', 'kv', 'browserStorage', 'actions', 'methods'].includes(key),
      ),
    'Unknown access field.',
  );
  const identity = config.plugins.find((p) => p.kind === 'identity');
  const { identity: grant = false, kv = null, actions = [] } = access;
  check(typeof grant === 'boolean' && (!grant || identity), 'Missing identity plugin.');
  const { browserStorage = false } = access;
  check(
    typeof browserStorage === 'boolean' &&
      (!browserStorage || config.plugins.some((p) => p.kind === 'browserStorage')),
    'Missing browser storage plugin.',
  );
  if (kv !== null) {
    check(
      config.plugins.some((p) => p.kind === 'kv'),
      'Missing KV plugin.',
    );
    check(
      fields(kv, ['scope', 'writers']) && ['personal', 'shared'].includes(kv.scope),
      'KV needs a scope and writers.',
    );
    if (kv.scope === 'personal') check(grant, 'Personal KV needs identity.');
    if (kv.writers !== 'all') {
      check(
        Array.isArray(kv.writers) &&
          (kv.writers.length === 0 || grant) &&
          kv.writers.every((id) =>
            identity?.provider === 'host'
              ? token(id) && id !== 'shared'
              : identity?.profiles.some((p) => p.id === id),
          ),
        'Unknown KV writer.',
      );
    }
  }
  check(
    Array.isArray(actions) &&
      actions.every((name) => config.plugins.some((p) => p.kind === 'action' && p.name === name)) &&
      new Set(actions).size === actions.length,
    'Missing or duplicate read action.',
  );
  const requested = access.methods ?? {};
  check(record(requested), 'Expected a method grant map.');
  const methods = {};
  for (const name of Object.keys(requested).sort()) {
    const p = config.plugins.find((p) => p.kind === 'extension' && p.name === name);
    const keys = requested[name];
    check(
      p &&
        Array.isArray(keys) &&
        keys.length &&
        new Set(keys).size === keys.length &&
        keys.every((k) => typeof k === 'string' && Object.hasOwn(p.methods, k)),
      `Missing or invalid method grant: ${name}.`,
    );
    methods[name] = [...keys].sort();
  }
  return freeze({
    identity: grant,
    ...(browserStorage ? { browserStorage: true } : {}),
    methods,
    kv: kv && { scope: kv.scope, writers: kv.writers === 'all' ? 'all' : [...kv.writers].sort() },
    actions: [...actions].sort(),
  });
}
export function link(config, artifact, grants = {}) {
  check(
    record(artifact) &&
      artifact.format === FORMAT &&
      typeof artifact.code === 'string' &&
      artifact.code.length > 0 &&
      artifact.code.length <= 160_000 &&
      Array.isArray(artifact.libraries),
    'Invalid artifact package.',
  );
  for (const lib of artifact.libraries) {
    check(
      record(lib) &&
        config.libraries.some(
          (l) => l.name === lib.name && l.version === lib.version && l.integrity === lib.integrity,
        ),
      'Missing or incompatible library.',
    );
  }
  const required = validateAccess(config, artifact.requires);
  for (const name of Object.keys(required.methods)) {
    const installed = config.plugins.find((p) => p.kind === 'extension' && p.name === name);
    check(artifact.versions?.[name] === installed.version, `Incompatible plugin: ${name}.`);
  }
  const approved = validateAccess(config, grants);
  check(
    JSON.stringify(required) === JSON.stringify(approved),
    'Package requirements do not match host grants.',
  );
  return approved;
}

export function versions(config, access) {
  return Object.fromEntries(
    Object.keys(access.methods ?? {}).map((name) => [
      name,
      config.plugins.find((p) => p.kind === 'extension' && p.name === name)?.version,
    ]),
  );
}
