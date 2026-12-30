import { frameHTML, config } from 'runtime:client';
import { check, freeze, link, MAX_VALUE } from './contract.js';
import { previewControls } from './preview.js';
import { createBridge } from './bridge.js';

export const contract = freeze(config);
const defaultStorage = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
};

/** The caller supplies a trusted scope and grants, never taken from an imported package. */
export function mount(target, artifact, options) {
  const grants = link(contract, artifact, options.grants);
  const code = artifact.code;
  const controller = new AbortController();
  const serve = createBridge(contract, {
    storage: defaultStorage,
    ...options,
    grants,
    signal: controller.signal,
  });
  const { initial, controls } = previewControls(options, (message) => {
    if (disposed || failed) return;
    if (!live && message.type === 'inspect') return options.onInspect?.(null);
    if (!port) return;
    if (message.type === 'props' || message.type === 'values') {
      port.postMessage({ type: 'update', props: initial.props, values: initial.values });
    } else port.postMessage(message);
  });
  const frame = document.createElement('iframe');
  const { onReady, onError } = options;
  frame.title = options.title ?? 'Artifact';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.hidden = true;
  frame.srcdoc = frameHTML;
  let port,
    failed = false,
    live = false,
    disposed = false,
    calls = 0,
    inFlight = 0;
  let period = performance.now();
  const pending = [];
  const timer = setTimeout(() => fail('The isolated worker did not produce a preview in time.'), 8000);
  function stop() {
    clearTimeout(timer);
    controller.abort();
    port?.close();
    pending.length = 0;
  }
  function dispose() {
    disposed = true;
    stop();
    frame.remove();
  }
  function fail(message, terminate = false) {
    if (failed || disposed) return;
    failed = true;
    stop();
    if (!live || terminate) frame.remove();
    else frame.inert = true;
    onError?.(message, { live, removed: !frame.isConnected });
  }
  async function reply(input) {
    if (failed || disposed) return;
    if (inFlight >= 16) return fail('Too many unfinished requests.', true);
    inFlight++;
    try {
      const result = await serve(input);
      if (result && !failed && !disposed) port.postMessage(result);
    } catch {
      fail('The host could not process the request.', true);
    } finally {
      inFlight--;
    }
  }
  frame.addEventListener(
    'load',
    () => {
      if (disposed || failed) return;
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = ({ data }) => {
        if (disposed || failed || !data || typeof data !== 'object') return;
        if (data.type === 'options') options.onOptions?.(data.definitions);
        else if (data.type === 'inspect' && live) options.onInspect?.(data.hit);
        else if (data.type === 'rpc') {
          const now = performance.now();
          if (now - period >= 1000) {
            period = now;
            calls = 0;
          }
          if (++calls > 64) return fail('The artifact exceeded the capability request limit.', true);
          if (
            !live &&
            ['kv.set', 'kv.delete', 'browser.set', 'browser.delete', 'action', 'invoke'].includes(data.method)
          ) {
            if (pending.length >= 16 || (typeof data.json === 'string' && data.json.length > MAX_VALUE))
              return fail('Startup request limit exceeded.', true);
            pending.push(data);
          } else void reply(data);
        } else if (data.type === 'runtime-error') {
          fail(typeof data.error === 'string' ? data.error.slice(0, 500) : 'The artifact stopped.');
        } else if (data.type === 'painted' && !live) {
          clearTimeout(timer);
          live = true;
          frame.hidden = false;
          onReady?.();
          for (const message of pending.splice(0)) void reply(message);
        }
      };
      // An opaque-origin frame requires '*'. Transfer once to its exact WindowProxy;
      // frame bootstrap checks parent and origin. All replies use the private port.
      frame.contentWindow.postMessage({ type: 'run', code, ...initial }, '*', [channel.port2]);
    },
    { once: true },
  );
  target.append(frame);
  return Object.freeze({ dispose, ...controls });
}
