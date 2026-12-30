import { availableHelpers } from './helpers.js';
import React, { useEffect, useRef, useState } from 'react';

// This module is compiled into the isolated worker only. The worker never sees
// a provider, endpoint, private handler, or host-controlled scope identifier.
export function createSDK(config, rpc, useOptions) {
  const identity = () => rpc('identity');
  /** Bind JSON methods to a fixed RPC family. @param prefix - Host-checked capability. */
  function store(prefix) {
    return Object.freeze({
      async get(key) {
        const r = await rpc(prefix + '.get', { key });
        return r.found ? JSON.parse(r.json) : undefined;
      },
      set: async (key, value) => rpc(prefix + '.set', { key, json: JSON.stringify(value) }),
      delete: (key) => rpc(prefix + '.delete', { key }),
    });
  }
  const kv = store('kv');
  const theme = Object.freeze(config.theme);
  const legacy = Object.freeze({
    identity,
    kv,
    theme,
    read: async (name, args = {}) => JSON.parse(await rpc('action', { name, json: JSON.stringify(args) })),
  });
  function useIdentity() {
    const [profile, setProfile] = useState(null);
    const [failure, fail] = useState(null);
    useEffect(() => {
      let live = true;
      identity().then(
        (p) => {
          if (live) setProfile(p);
        },
        (e) => {
          if (live) fail(e);
        },
      );
      return () => {
        live = false;
      };
    }, []);
    if (failure) throw failure;
    return profile;
  }
  /** Create a hook with a fixed backend, never a selector from TSX. @param db - Bound JSON methods. */
  function storageHook(db) {
    return function useStorage(key, initial) {
      const generation = useRef(0);
      const [entry, setEntry] = useState({ key, value: initial, loading: true });
      useEffect(() => {
        const seq = ++generation.current;
        setEntry({ key, value: initial, loading: true });
        db.get(key).then(
          (v) => {
            if (seq === generation.current) setEntry({ key, value: v === undefined ? initial : v });
          },
          (e) => {
            if (seq === generation.current) setEntry({ key, value: initial, error: e.message });
          },
        );
        return () => {
          generation.current++;
        };
      }, [key]);
      const current = entry.key === key ? entry : { key, value: initial, loading: true };
      const busy = useRef(false);
      async function write(value) {
        if (current.loading || busy.current || current.key !== key) return false;
        const seq = ++generation.current;
        busy.current = true;
        setEntry({ ...current, saving: true, error: null });
        try {
          await db.set(key, value);
          if (seq === generation.current) setEntry({ key, value });
          return true;
        } catch (error) {
          if (seq === generation.current) setEntry({ key, value: current.value, error: error.message });
          return false;
        } finally {
          busy.current = false;
        }
      }
      return [
        current.value,
        write,
        { loading: !!current.loading, saving: !!current.saving, error: current.error ?? null },
      ];
    };
  }
  const useKV = storageHook(kv);
  const component =
    (tag, base) =>
    ({ style, ...props }) =>
      React.createElement(tag, { ...props, style: { ...base, ...style } });
  const Button = component('button', {
    backgroundColor: theme.accent,
    color: '#ffffff',
    border: 'none',
    padding: '11px 15px',
    borderRadius: 9,
    fontWeight: 650,
    cursor: 'pointer',
  });
  const Card = component('section', {
    backgroundColor: '#ffffff',
    border: '1px solid #dedfd7',
    borderRadius: 14,
    padding: 18,
  });
  const Input = component('input', {
    backgroundColor: '#ffffff',
    border: '1px solid #cdd1c5',
    borderRadius: 7,
    padding: 9,
    color: theme.ink,
  });
  const sdk = {
    '@artifact/sdk': legacy,
    '@artifacts/options': Object.freeze({ useOptions }),
    '@artifacts/theme': { theme, useTheme: () => theme },
    '@artifacts/ui': { Button, Card, Input },
  };
  for (const p of config.plugins) {
    if (p.kind === 'identity') sdk['@artifacts/identity'] = { identity, useIdentity };
    if (p.kind === 'browserStorage') {
      const storage = store('browser');
      const useBrowserStorage = storageHook(storage);
      // Earlier saved TSX can still read its own keys. Only advertise the capability-specific names.
      sdk['@artifact/browser'] = {
        storage,
        useBrowserStorage,
        browser: storage,
        useBrowser: useBrowserStorage,
      };
    }
    if (p.kind === 'kv') sdk['@artifacts/kv'] = { kv, useKV };
    if (p.kind !== 'extension') continue;
    const methods = {};
    for (const method of Object.keys(p.methods)) {
      methods[method] = async (args = {}) =>
        JSON.parse(await rpc('invoke', { plugin: p.name, operation: method, json: JSON.stringify(args) }));
    }
    const helpers = availableHelpers(p.name, Object.keys(methods)).map(([name]) => name);
    if (helpers.includes('useCounter')) {
      methods.useCounter = function useCounter(key) {
        const requested = useRef(0);
        const [state, set] = useState({ key, value: 0, loading: true });
        const view = state.key === key ? state : { key, value: 0, loading: true };
        useEffect(() => {
          let live = true,
            timer;
          set({ key, value: 0, loading: true });
          async function sync() {
            const seq = ++requested.current;
            try {
              const result = await methods.get({ key });
              if (live && seq === requested.current) set({ ...result, key });
            } catch (e) {
              if (live && seq === requested.current)
                set((old) => ({ ...old, error: e.message, loading: false }));
            }
            if (live) timer = setTimeout(sync, 1400);
          }
          sync();
          return () => {
            live = false;
            requested.current++;
            clearTimeout(timer);
          };
        }, [key]);
        const add = async (delta = 1) => {
          const seq = ++requested.current;
          try {
            const result = await methods.increment({ key, delta });
            if (seq === requested.current) set({ ...result, key });
            return true;
          } catch (e) {
            if (seq === requested.current) set((old) => ({ ...old, error: e.message, loading: false }));
            return false;
          }
        };
        return [view.value, add, { loading: !!view.loading, error: view.error ?? null }];
      };
    }
    if (helpers.includes('subscribe')) {
      methods.subscribe = (handler, onError = () => {}) => {
        let live = true,
          timer,
          last = -1;
        async function poll() {
          try {
            const { events } = await methods.recent({});
            if (live)
              for (const item of events)
                if (item.id > last) {
                  last = item.id;
                  handler(item);
                }
          } catch (error) {
            if (live) onError(error);
          }
          if (live) timer = setTimeout(poll, 1600);
        }
        poll();
        return () => {
          live = false;
          clearTimeout(timer);
        };
      };
    }
    sdk['@artifacts/' + p.name] = Object.freeze(methods);
  }
  return Object.freeze(sdk);
}
