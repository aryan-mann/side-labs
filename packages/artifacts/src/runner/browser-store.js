import { check, MAX_KEYS, MAX_VALUE } from '../contract.js';

const encode = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true });

/** Open only the host's dedicated object store. @param signal - Lifetime of the preview request. */
function open(signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = indexedDB.open('artifact-browser-v1', 1);
    const cancel = () => reject(new Error('Browser storage unavailable.'));
    let blocked = false;
    signal.addEventListener('abort', cancel, { once: true });
    request.onblocked = () => {
      blocked = true;
      cancel();
    };
    request.onupgradeneeded = () => request.result.createObjectStore('values');
    request.onerror = () => {
      signal.removeEventListener('abort', cancel);
      cancel();
    };
    request.onsuccess = () => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted || blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

/** Enforce the key limit inside the same transaction as a write, including across tabs.
 * @param db - Dedicated database. @param id - Opaque [scope, entry] pair.
 * @param method - Validated operation. @param sealed - Ciphertext for set. @param signal - Request lifetime.
 */
function access(db, id, method, sealed, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const tx = db.transaction('values', method === 'get' ? 'readonly' : 'readwrite');
    const store = tx.objectStore('values');
    let result;
    function cancel() {
      // A commit may already have finished before its completion event is delivered.
      try {
        tx.abort();
      } catch {
        /* no longer active */
      }
    }
    signal.addEventListener('abort', cancel, { once: true });
    tx.onabort = () => {
      signal.removeEventListener('abort', cancel);
      reject(new Error('Browser storage unavailable.'));
    };
    tx.oncomplete = () => {
      signal.removeEventListener('abort', cancel);
      resolve(result);
    };
    if (method === 'get') {
      const read = store.get(id);
      read.onsuccess = () => {
        result = read.result;
      };
    } else if (method === 'delete') store.delete(id);
    else {
      store.put(sealed, id);
      const count = store.count(IDBKeyRange.bound([id[0]], [id[0], []], false, true));
      count.onsuccess = () => {
        if (count.result > MAX_KEYS) tx.abort();
      };
    }
  });
}

/** Derive opaque indexes and a non-exportable value key. No key, name or plaintext in IDB.
 * @param encoded - Host-provided base64 encoding of a random 256-bit per-account/app key.
 */
async function binding(encoded) {
  const raw = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  check(raw.byteLength === 32, 'Invalid browser binding.');
  const index = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = async (name) => crypto.subtle.sign('HMAC', index, encode.encode(name));
  const key = await crypto.subtle.importKey('raw', await digest('value-key'), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  return { key, digest, scope: await digest('scope') };
}

/** Bind once in the trusted parent, outside both frames. Only called through bindHostKV.
 * @param encoded - Trusted host key, never taken from source or a message.
 */
export function browserStore(encoded) {
  check(typeof encoded === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(encoded), 'Invalid browser binding.');
  let ready;
  return async ({ method, key: name, json }, signal) => {
    const { key, digest, scope } = await (ready ??= binding(encoded));
    const entry = await digest('entry:' + name);
    const id = [scope, entry];
    let sealed;
    if (method === 'set') {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const bytes = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: entry },
        key,
        encode.encode(json),
      );
      sealed = { iv, bytes };
    }
    const db = await open(signal);
    let hit;
    try {
      hit = await access(db, id, method, sealed, signal);
    } finally {
      db.close();
    }
    if (method !== 'get') return null;
    if (hit === undefined) return { found: false, json: null };
    check(hit?.iv?.byteLength === 12 && hit?.bytes?.byteLength <= MAX_VALUE + 16, 'Invalid browser data.');
    const bytes = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: hit.iv, additionalData: entry },
      key,
      hit.bytes,
    );
    return { found: true, json: decode.decode(bytes) };
  };
}
