import { previewControls } from '../preview.js';
import { browserStore } from './browser-store.js';
import { bindHostKV } from '../host-kv.js';

// Loaded directly from the same-origin static asset directory, never from user content.
const runner = new URL('./runner.html', import.meta.url);
const sessions = new WeakMap();

export function runPreview(container, options) {
  let { source } = options;
  const { onReady, onError, onStop, onOptions, onInspect, browserKey, kv, globalKeys = [] } = options;
  if (!(container instanceof HTMLElement) || !container.isConnected)
    throw new Error('Attach the preview container first.');
  if (runner.origin !== location.origin || !['http:', 'https:'].includes(runner.protocol))
    throw new Error('Serve the runner on the host origin.');
  if (typeof source !== 'string' || source.length > 32768)
    throw new Error('Keep the source under 32,768 characters.');
  if (document.hidden) throw new Error('Run the preview in a visible tab.');
  if (kv === undefined && globalKeys.length) throw new Error('Storage is required for shared keys.');
  const browser = browserKey !== undefined;
  if (browser && kv !== undefined) throw new Error('Choose one storage binding.');
  const storage = browser
    ? bindHostKV(browserStore(browserKey))
    : kv === undefined
      ? null
      : bindHostKV(kv, globalKeys);
  const keys = storage ? [...globalKeys] : [];
  const { initial, controls } = previewControls(options, (message) => {
    if (phase === 'closed') return;
    if (phase !== 'ready' && message.type === 'inspect') return onInspect?.(null);
    if (phase === 'running' || phase === 'ready') port1.postMessage({ id, ...message });
  });
  const controller = new AbortController();
  sessions.get(container)?.dispose();
  const id =
    'run-' +
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const frame = document.createElement('iframe');
  frame.title = 'Artifact preview';
  frame.referrerPolicy = 'no-referrer';
  Object.assign(frame.style, { width: '100%', height: '100%', border: '0', display: 'block' });
  frame.src = runner.href;
  let phase = 'loading';
  const { port1, port2 } = new MessageChannel();
  const timeout = setTimeout(() => fail('The preview did not start in time.'), 25000);
  function dispose() {
    if (phase === 'closed') return;
    phase = 'closed';
    clearTimeout(timeout);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', stop);
    sessions.delete(container);
    controller.abort();
    port1.close();
    frame.remove(); // tears down both workers and the nested sandbox, including on a mid-compile cancel
  }
  function stop() {
    if (phase === 'closed') return;
    dispose();
    onStop?.();
  }
  function visibility() {
    if (document.hidden) stop();
  }
  function fail(message) {
    if (phase === 'closed') return;
    dispose();
    onError?.(message);
  }
  frame.addEventListener('load', () => {
    if (phase === 'closed') return;
    try {
      // Do not send source to a redirect or fallback document. Connect first, then use the port only.
      if (phase !== 'loading' || frame.contentWindow.location.href !== runner.href) throw new Error();
      phase = 'connecting';
      frame.contentWindow.postMessage({ type: 'artifact-connect/1', id }, runner.origin, [port2]);
    } catch {
      fail('Could not connect to the preview runner.');
    }
  });
  // Nothing from the app can select a route, account, revision, or another port.
  // Reply to the original one-shot port only. Abort pending network calls on Stop.
  async function serve(request, reply) {
    if (!reply || !storage || (phase !== 'ready' && !(phase === 'running' && request?.method === 'get')))
      return fail('Unexpected storage request.');
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    function finish(message) {
      signal.removeEventListener('abort', cancel);
      if (!controller.signal.aborted) reply.postMessage(message);
      reply.close();
    }
    function cancel() {
      finish({ ok: false });
    }
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const value = await storage(request, signal);
      if (!signal.aborted) finish({ ok: true, value });
    } catch {
      if (!signal.aborted) cancel();
    }
  }
  port1.onmessage = ({ data, ports }) => {
    if (phase === 'closed' || data?.id !== id) return;
    if (phase === 'connecting' && data.type === 'connected') {
      phase = 'running';
      port1.postMessage({
        id, source, preview: initial,
        ...(browser ? { browserStorage: true } : storage ? { globalKeys: keys } : {}),
      });
      source = '';
    } else if (data.type === 'options') {
      onOptions?.(data.definitions);
    } else if (data.type === 'inspect' && phase === 'ready') {
      onInspect?.(data.hit);
    } else if (data.type === 'storage') {
      void serve(data.request, ports[0]);
    } else if (phase === 'running' && data.type === 'ready') {
      clearTimeout(timeout);
      phase = 'ready';
      onReady?.();
    } else if (data.type === 'error' && typeof data.message === 'string') {
      fail(data.message.slice(0, 500));
    }
  };
  const session = Object.freeze({ dispose, ...controls });
  sessions.set(container, session);
  window.addEventListener('pagehide', stop);
  document.addEventListener('visibilitychange', visibility);
  container.append(frame);
  return session;
}
