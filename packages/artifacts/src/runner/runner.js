import { mount, contract } from './runtime.mjs';

// Trusted shell. Only the opaque inner frame's isolated worker executes generated code.
function connect(event) {
  const { data, ports } = event;
  if (
    parent === window ||
    event.source !== parent ||
    event.origin !== location.origin ||
    ports.length !== 1 ||
    data?.type !== 'artifact-connect/1' ||
    typeof data.id !== 'string' ||
    !/^run-[a-f0-9]{32}$/.test(data.id)
  )
    return;
  window.removeEventListener('message', connect);
  const [port] = ports;
  const id = data.id;
  let compiler,
    timer,
    session,
    closed = false;
  // This trusted frame has no network access. Forward one checked call at a time
  // through a one-shot reply port. The host's session stays outside both frames.
  function hostKV(request, signal) {
    return new Promise((resolve, reject) => {
      if (closed || signal.aborted) return reject(new Error('Preview stopped.'));
      const { port1, port2 } = new MessageChannel();
      function close() {
        port1.close();
        signal.removeEventListener('abort', abort);
      }
      function abort() {
        close();
        reject(new Error('Storage unavailable.'));
      }
      signal.addEventListener('abort', abort, { once: true });
      port1.onmessage = ({ data }) => {
        if (closed || !data?.ok) return abort();
        close();
        resolve(data.value);
      };
      port.postMessage({ id, type: 'storage', request }, [port2]);
    });
  }
  function cancelCompile() {
    clearTimeout(timer);
    compiler?.terminate();
    compiler = undefined;
  }
  function dispose() {
    if (closed) return;
    closed = true;
    cancelCompile();
    session?.dispose();
    port.close();
  }
  function fail(message) {
    if (closed) return;
    port.postMessage({ id, type: 'error', message: String(message || 'Preview failed.').slice(0, 500) });
    dispose();
  }
  window.addEventListener('pagehide', dispose, { once: true });
  port.onmessage = ({ data: input }) => {
    port.onmessage = null;
    const browser =
      input?.browserStorage === true && contract.plugins.some((p) => p.kind === 'browserStorage');
    const storage =
      Array.isArray(input?.globalKeys) &&
      contract.plugins.some((p) => p.kind === 'kv' && p.provider === 'callback');
    if (
      closed ||
      input?.id !== id ||
      typeof input.source !== 'string' ||
      input.source.length > 32768 ||
      !input.preview ||
      Object.keys(input).length !== (storage || browser ? 4 : 3)
    )
      return fail('Expected a single TSX source of up to 32,768 characters.');
    // Never spread caller data into mount options: bindings are fixed for this run.
    const { preview } = input;
    port.onmessage = ({ data }) => {
      if (closed || data?.id !== id) return;
      try {
        if (data.type === 'props') {
          if (session) session.setProps(data.props);
          else preview.props = data.props;
        } else if (data.type === 'values') {
          if (session) session.setValues(data.values);
          else preview.values = data.values;
        } else if (data.type === 'inspect') session?.inspectAt(data.x, data.y);
        else if (data.type === 'highlight') session?.highlight(data.node);
      } catch (error) {
        fail(error.message);
      }
    };
    try {
      compiler = new Worker(new URL('./compiler.js', import.meta.url), { name: 'artifact-compiler' });
      timer = setTimeout(() => fail('The compiler timed out.'), 12000);
      compiler.onerror = (e) => {
        e.preventDefault();
        fail('The preview compiler could not start.');
      };
      compiler.onmessage = ({ data: result }) => {
        if (closed || !compiler || result?.id !== id) return;
        cancelCompile();
        if (result.error) return fail(result.error);
        try {
          session = mount(document.querySelector('main'), result.pkg, {
            artifactId: id,
            component: preview.component,
            props: preview.props,
            values: preview.values,
            onOptions: (definitions) => port.postMessage({ id, type: 'options', definitions }),
            onInspect: (hit) => port.postMessage({ id, type: 'inspect', hit }),
            environment: 'preview',
            grants: browser
              ? { browserStorage: true }
              : storage
                ? { kv: { scope: 'shared', writers: 'all' } }
                : {},
            ...(browser ? { browserStore: hostKV } : storage ? { hostKV, globalKeys: input.globalKeys } : {}),
            onReady: () => {
              if (!closed) port.postMessage({ id, type: 'ready' });
            },
            onError: fail,
          });
        } catch (error) {
          fail(error.message);
        }
      };
      compiler.postMessage({
        id,
        source: input.source,
        ...(browser ? { browserStorage: true } : storage ? { storage: true } : {}),
      });
    } catch {
      fail('The preview compiler is unavailable.');
    }
  };
  port.postMessage({ id, type: 'connected' });
}
window.addEventListener('message', connect);
