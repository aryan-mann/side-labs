// Shared by static consumers, the isolated worker and the trusted frame. Return
// fresh data only: never forward arbitrary worker objects to the embedding host.
const color = /^#[0-9a-f]{6}$/i;
const reserved = new Set(['__proto__', 'prototype', 'constructor', 'key', 'ref']);

function plain(value) {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function readMap(input, parse) {
  if (!plain(input)) throw new Error('Expected a plain object.');
  const keys = Object.keys(input);
  if (keys.length > 500) throw new Error('Too many preview fields.');
  let remaining = 32_768;
  function charge(text) {
    remaining -= text.length + 1;
    if (remaining < 0) throw new Error('Preview fields are too large.');
  }
  const result = {};
  for (const key of keys) {
    if (!key || reserved.has(key)) throw new Error('Invalid or reserved preview field.');
    charge(key);
    const field = Object.getOwnPropertyDescriptor(input, key);
    if (!field || !Object.hasOwn(field, 'value')) throw new Error('Expected a data field.');
    result[key] = parse(field.value, charge);
  }
  return result;
}

function primitive(value, charge) {
  if (typeof value === 'string') charge(value);
  else if (typeof value !== 'boolean' && !Number.isFinite(value))
    throw new Error('Expected a string, boolean or finite number.');
  return value;
}

function definition(input, charge) {
  if (Array.isArray(input)) {
    if (!input.length || input.length > 500) throw new Error('Expected 1–500 select choices.');
    const options = [];
    for (const item of input) {
      if (typeof item !== 'string') throw new Error('Expected string choices.');
      charge(item);
      options.push(item);
    }
    return { type: 'select', value: options[0], options };
  }
  if (plain(input)) {
    const range = {};
    for (const key of Object.keys(input)) {
      const value = Object.getOwnPropertyDescriptor(input, key)?.value;
      if (!['value', 'min', 'max', 'step'].includes(key) || !Number.isFinite(value))
        throw new Error('Expected numeric value, min, max or step.');
      range[key] = value;
    }
    const { value, min, max, step } = range;
    if (value === undefined || value < min || value > max || step <= 0)
      throw new Error('Expected a numeric default in bounds and a positive step.');
    return { type: min !== undefined && max !== undefined ? 'range' : 'number', ...range };
  }
  const value = primitive(input, charge);
  const type = typeof value === 'string' ? (color.test(value) ? 'color' : 'text') : typeof value;
  return { type, value };
}

export function normalizeOptions(schema) {
  return readMap(schema, definition);
}

export function previewValues(input) {
  return readMap(input, primitive);
}

// Stale overrides (including removed options) must not break a new revision.
export function resolveOptions(definitions, overrides) {
  const result = {};
  for (const [key, def] of Object.entries(definitions)) {
    const value = Object.hasOwn(overrides, key) ? overrides[key] : undefined;
    const valid = typeof value === typeof def.value &&
      (def.type !== 'select' || def.options.includes(value)) &&
      (def.type !== 'color' || color.test(value)) &&
      !(value < def.min || value > def.max);
    result[key] = valid ? value : def.value;
  }
  return result;
}
