import { check, fields, MAX_VALUE } from './contract.js';

const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const sharedPattern = /^global\.[A-Za-z0-9][A-Za-z0-9._-]{0,56}$/;
const encoder = new TextEncoder();

function validateJSON(json) {
  check(
    typeof json === 'string' && json.length <= MAX_VALUE && encoder.encode(json).length <= MAX_VALUE,
    'Storage values must be at most 8,192 UTF-8 bytes.',
  );
  try {
    JSON.parse(json);
  } catch {
    throw new Error('Invalid storage value.');
  }
}

/** Snapshot the trusted host's grant. Never pass scope, errors or extra response fields through to TSX. */
export function bindHostKV(handler, globalKeys = []) {
  check(typeof handler === 'function', 'This app needs a storage connection.');
  check(Array.isArray(globalKeys) && globalKeys.length <= 8, 'Choose up to eight shared keys.');
  const allowed = new Set(globalKeys);
  check(
    allowed.size === globalKeys.length &&
      [...allowed].every((k) => typeof k === 'string' && sharedPattern.test(k)),
    'Invalid shared key grant.',
  );
  return async (request, signal) => {
    signal.throwIfAborted();
    const { method, key, json } = request;
    check(
      ['get', 'set', 'delete'].includes(method) &&
        fields(request, method === 'set' ? ['method', 'key', 'json'] : ['method', 'key']) &&
        typeof key === 'string' &&
        keyPattern.test(key),
      'Invalid storage request.',
    );
    check(!key.startsWith('global.') || allowed.has(key), 'Shared key not granted.');
    if (method === 'set') validateJSON(json);
    try {
      const value = await handler(method === 'set' ? { method, key, json } : { method, key }, signal);
      signal.throwIfAborted();
      if (method !== 'get') {
        check(value === null, 'Expected acknowledgment.');
        return null;
      }
      check(fields(value, ['found', 'json']) && typeof value.found === 'boolean', 'Expected a stored value.');
      if (value.found) validateJSON(value.json);
      else check(value.json === null, 'Expected null.');
      return { found: value.found, json: value.json };
    } catch {
      throw new Error('Storage request failed.');
    }
  };
}
