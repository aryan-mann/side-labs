import { z } from 'zod';
import { check, freeze, record, token } from './contract.js';

// Never serialize handlers, their closures, credentials, or the binding objects.
const implementations = new WeakMap();
const core = new Set(['identity', 'theme', 'options', 'ui', 'kv', 'sdk']);
const reserved = new Set(
  'then default constructor prototype __proto__ import export return function var const let class new this delete await yield void in instanceof static super async interface extends enum debugger from if else for while switch break continue throw try catch finally case do with true false null'.split(
    ' ',
  ),
);
export function definePlugin({ name, version = '1', description, methods }) {
  check(token(name) && !core.has(name), 'Invalid or reserved plugin name.');
  check(typeof version === 'string' && /^[a-zA-Z0-9.-]{1,48}$/.test(version), 'Invalid plugin version.');
  check(
    typeof description === 'string' && description.length > 0 && description.length <= 1500,
    'Describe the plugin.',
  );
  check(
    record(methods) && Object.keys(methods).length > 0 && Object.keys(methods).length <= 32,
    'Provide 1–32 named methods.',
  );
  const specs = {},
    handlers = {};
  for (const [key, m] of Object.entries(methods)) {
    check(
      /^[a-z][a-zA-Z0-9]{0,47}$/.test(key) && !reserved.has(key),
      'Use a named, non-reserved plugin method.',
    );
    check(
      m?.input instanceof z.ZodObject && m.output?.safeParseAsync && typeof m.handler === 'function',
      'Use Zod object input, Zod output and a host handler.',
    );
    const input = m.input.strict();
    const output = m.output instanceof z.ZodObject ? m.output.strict() : m.output;
    check(typeof (m.description ?? '') === 'string', 'Invalid method description.');
    specs[key] = {
      description: m.description ?? '',
      input: z.toJSONSchema(input),
      output: z.toJSONSchema(output),
    };
    handlers[key] = { input, output, handler: m.handler, description: m.description };
  }
  const spec = freeze({ kind: 'extension', name, version, description, methods: specs });
  implementations.set(spec, handlers);
  return spec;
}
export function mockPlugin(plugin, handlers) {
  const methods = implementations.get(plugin);
  check(
    methods && record(handlers) && Object.keys(handlers).length === Object.keys(methods).length,
    'Mock every method explicitly.',
  );
  return definePlugin({
    ...plugin,
    methods: Object.fromEntries(
      Object.entries(methods).map(([key, m]) => [key, { ...m, handler: handlers[key] }]),
    ),
  });
}
export function privateMethods(plugin) {
  const handlers = implementations.get(plugin);
  check(handlers, 'Use definePlugin() rather than a serialized descriptor to register handlers.');
  return handlers;
}
