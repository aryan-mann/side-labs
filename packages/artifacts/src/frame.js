import { normalizeOptions } from './options.js';
import workerCode from 'embedded:worker';
import {
  tags,
  stringProps,
  inspectionProps,
  boolProps,
  inputTypes,
  buttonTypes,
  events,
  styleProps,
  isStyleValue,
} from './presentation.js';

const surface = document.getElementById('surface');
const base = new URL(document.baseURI);
// A downloaded file has an opaque postMessage origin in Chromium. Keep the
// WindowProxy check, and never admit a null sender on an HTTP(S) page.
const parentOrigin = base.protocol === 'file:' ? 'null' : base.origin;
let initialized = false;

window.addEventListener('message', (event) => {
  if (
    initialized ||
    event.source !== parent ||
    event.origin !== parentOrigin ||
    event.data?.type !== 'run' ||
    event.ports.length !== 1 ||
    typeof event.data.code !== 'string' ||
    event.data.code.length > 160_000
  )
    return;
  initialized = true;
  const host = event.ports[0];
  const workerUrl = URL.createObjectURL(
    new Blob(
      [
        workerCode,
        '\n;self.__artifactStart(function(module, exports, require) {\n',
        event.data.code,
        '\n});\n',
      ],
      { type: 'text/javascript' },
    ),
  );
  let worker;
  let port;
  let timer;
  let paintTimer;
  let pendingPaint;
  let previousOptions;
  let failed = false;
  const fail = (message) => {
    if (failed) return;
    failed = true;
    surface.inert = true;
    clearInterval(timer);
    clearTimeout(paintTimer);
    URL.revokeObjectURL(workerUrl);
    worker?.terminate();
    port?.close();
    host.postMessage({ type: 'runtime-error', error: message });
  };
  try {
    worker = new Worker(workerUrl, { name: 'artifact' });
  } catch {
    fail('The browser could not start the isolated worker.');
    return;
  }
  worker.addEventListener('error', (event) => {
    event.preventDefault();
    fail('The isolated worker stopped before it could finish.');
  });
  const channel = new MessageChannel();
  port = channel.port1;
  const { component, props, values } = event.data;
  worker.postMessage({ type: 'start', component, props, values }, [channel.port2]);
  let lastPong = Date.now();
  timer = setInterval(() => {
    const now = Date.now();
    if (!document.hidden && now - lastPong > 8_000 && now - previousTick < 3_000) {
      fail('The artifact stopped responding.');
    }
    previousTick = now;
    port.postMessage({ type: 'ping' });
  }, 1_000);
  let previousTick = lastPong;
  let nodes = new Map();
  let firstPaint = true;
  const elementIds = new WeakMap();
  let highlighted;
  function highlight(id) {
    const instance = nodes.get(id);
    if (highlighted) Element.prototype.removeAttribute.call(highlighted, 'data-artifact-highlight');
    highlighted = instance?.tag ? instance.element : null;
    if (highlighted) Element.prototype.setAttribute.call(highlighted, 'data-artifact-highlight', '');
  }
  // Only the frame sees the DOM. Resolve against the validated, current tree,
  // not author-supplied id attributes or messages from the program.
  function inspect(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const element = document.elementFromPoint(x, y);
    const leaf = nodes.get(elementIds.get(element));
    if (!leaf?.tag || leaf.element !== element) return null;
    const id = leaf.inspectId;
    const target = nodes.get(id);
    const rect = Element.prototype.getBoundingClientRect.call(target.element);
    const { designId, designTitle, id: elementId } = target.props;
    return {
      id, tag: target.tag, text: leaf.text,
      ...(designId ? { designId } : {}),
      ...(designTitle ? { designTitle } : {}),
      ...(elementId ? { elementId: elementId.slice(0, 128) } : {}),
      x: rect.x, y: rect.y, width: rect.width, height: rect.height,
    };
  }
  const action = (id, type, element) =>
    port.postMessage({
      type: 'event',
      id,
      event: type,
      value: typeof element.value === 'string' ? element.value.slice(0, 4_096) : '',
      checked: element.checked === true,
    });

  // Do not enable allow-forms. Emulate submit for the restricted form controls
  // without invoking native submission (even if the artifact supplies a form).
  function submit(form) {
    if (form && HTMLFormElement.prototype.checkValidity.call(form)) {
      EventTarget.prototype.dispatchEvent.call(form, new Event('submit', { cancelable: true }));
    }
  }

  // Worker data is never interpreted as HTML, script, URLs, or arbitrary attributes.
  // Validate the whole tree before touching the existing DOM.
  function paint({ tree, schema }) {
    const definitions = normalizeOptions(schema);
    const signature = JSON.stringify(definitions);
    let count = 0;
    let budget = 48_000;
    const ids = new Set();
    const validText = (value, max) =>
      typeof value === 'string' && value.length <= max && (budget -= value.length) >= 0;
    function valid(node, depth) {
      if (++count > 500 || depth > 24 || !Number.isSafeInteger(node?.id) || ids.has(node.id)) return false;
      ids.add(node.id);
      if (!Object.hasOwn(node, 'tag')) return validText(node.text, 4_096);
      if (
        !tags.has(node.tag) ||
        !node.props ||
        typeof node.props !== 'object' ||
        Array.isArray(node.props) ||
        !Array.isArray(node.listening) ||
        node.listening.length > 3 ||
        !node.listening.every((e) => events.includes(e)) ||
        !Array.isArray(node.children)
      )
        return false;
      for (const [key, value] of Object.entries(node.props)) {
        if (stringProps.has(key) && validText(value, 512)) continue;
        if (Object.hasOwn(inspectionProps, key) && validText(value, inspectionProps[key].limit)) continue;
        if (boolProps.has(key) && typeof value === 'boolean') continue;
        if (['value', 'defaultValue'].includes(key) && validText(value, 4_096)) continue;
        if (
          key === 'type' &&
          ((node.tag === 'input' && inputTypes.has(value)) ||
            (node.tag === 'button' && buttonTypes.has(value)))
        )
          continue;
        if (
          key === 'style' &&
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.entries(value).every(
            ([prop, val]) => styleProps.has(prop) && isStyleValue(val) && validText(val, 160),
          )
        )
          continue;
        return false;
      }
      return validList(node.children, depth + 1);
    }
    function validList(list, depth) {
      if (!Array.isArray(list) || list.length > 500) return false;
      for (const child of list) if (!valid(child, depth)) return false;
      return true;
    }
    if (!validList(tree, 1)) return fail('The artifact returned an unsupported preview tree.');
    const next = new Map();
    function reconcile(parent, children, markedId) {
      let index = 0;
      for (const node of children) {
        const tag = node.tag ?? null;
        let instance = nodes.get(node.id);
        const fresh = !instance || instance.tag !== tag;
        if (fresh) {
          const element = tag ? document.createElement(tag) : document.createTextNode('');
          instance = { tag, element, props: {}, listening: new Set() };
          if (tag) {
            elementIds.set(element, node.id);
            element.addEventListener('click', (event) => {
              if (instance.listening.has('click')) action(node.id, 'click', element);
              if (tag === 'button' && element.type === 'submit') {
                event.preventDefault();
                submit(element.form);
              }
            });
            if (tag === 'input')
              element.addEventListener('keydown', (event) => {
                if (
                  event.key !== 'Enter' ||
                  event.isComposing ||
                  !element.form ||
                  !['text', 'number'].includes(element.type)
                )
                  return;
                const button = Element.prototype.querySelector.call(element.form, 'button[type="submit"]');
                event.preventDefault();
                if (button) {
                  if (!button.disabled) button.click();
                } else submit(element.form);
              });
            element.addEventListener('input', () => {
              if (instance.listening.has('change')) action(node.id, 'change', element);
            });
            if (tag === 'form')
              element.addEventListener('submit', (event) => {
                event.preventDefault();
                if (instance.listening.has('submit')) action(node.id, 'submit', element);
              });
          }
        }
        const { element } = instance;
        next.set(node.id, instance);
        const at = parent.childNodes[index++] ?? null;
        if (at !== element) parent.insertBefore(element, at);
        if (!tag) {
          if (element.data !== node.text) element.data = node.text;
          continue;
        }
        instance.listening = new Set(node.listening);
        element.hidden = node.hidden === true;
        for (const key of stringProps) {
          const attr = { className: 'class', htmlFor: 'for' }[key] ?? key;
          const val = node.props[key];
          if (val === instance.props[key]) continue;
          if (val === undefined) element.removeAttribute(attr);
          else element.setAttribute(attr, val);
        }
        for (const key of boolProps) {
          if (['checked', 'autoFocus'].includes(key)) continue;
          element.toggleAttribute(key.toLowerCase(), node.props[key] === true);
        }
        if (tag === 'input' || tag === 'button')
          element.type = node.props.type ?? (tag === 'input' ? 'text' : 'button');
        if (
          (tag === 'input' || tag === 'textarea') &&
          node.props.value !== undefined &&
          element.value !== node.props.value
        )
          element.value = node.props.value;
        if (
          fresh &&
          (tag === 'input' || tag === 'textarea') &&
          node.props.value === undefined &&
          node.props.defaultValue !== undefined
        )
          element.value = node.props.defaultValue;
        if (tag === 'input' && node.props.checked !== undefined) element.checked = node.props.checked;
        if (tag === 'progress' && node.props.value !== undefined)
          element.value = Number(node.props.value) || 0;
        for (const key of Object.keys(instance.props.style ?? {}))
          if (!Object.hasOwn(node.props.style ?? {}, key)) element.style[key] = '';
        for (const [key, val] of Object.entries(node.props.style ?? {}))
          if (val !== instance.props.style?.[key]) element.style[key] = val;
        instance.props = node.props;
        // Resolve the nearest explicit marker from the validated tree. Never
        // traverse form properties or mix a container's other labels into a hit.
        const marker = node.props.designId || node.props.designTitle ? node.id : markedId;
        instance.inspectId = marker ?? node.id;
        instance.text = node.children.some((child) => child.tag)
          ? ''
          : node.children.map((child) => child.text).join('').trim().replace(/\s+/g, ' ').slice(0, 512);
        reconcile(element, node.children, marker);
      }
      while (parent.childNodes.length > index) parent.lastChild.remove();
    }
    reconcile(surface, tree);
    nodes = next;
    if (highlighted && nodes.get(elementIds.get(highlighted))?.element !== highlighted) highlight(null);
    if (signature !== previousOptions) {
      previousOptions = signature;
      host.postMessage({ type: 'options', definitions });
    }
    if (firstPaint) {
      firstPaint = false;
      URL.revokeObjectURL(workerUrl);
      host.postMessage({ type: 'painted' });
    }
  }
  port.onmessage = ({ data }) => {
    if (failed || !data || typeof data.type !== 'string') return;
    if (data.type === 'paint') {
      pendingPaint = data;
      paintTimer ??= setTimeout(() => {
        paintTimer = undefined;
        try {
          paint(pendingPaint);
        } catch {
          fail('The frame could not render this preview.');
        }
        pendingPaint = undefined;
      }, 16);
    }
    if (data.type === 'runtime-error')
      fail(typeof data.error === 'string' ? data.error.slice(0, 500) : 'The artifact stopped.');
    if (data.type === 'pong') lastPong = Date.now();
    if (data.type === 'rpc') host.postMessage(data);
  };
  host.onmessage = ({ data }) => {
    if (failed) return;
    if (data?.type === 'result' || data?.type === 'update') port.postMessage(data);
    if (data?.type === 'inspect') host.postMessage({ type: 'inspect', hit: inspect(data.x, data.y) });
    if (data?.type === 'highlight') highlight(data.node);
  };
});
