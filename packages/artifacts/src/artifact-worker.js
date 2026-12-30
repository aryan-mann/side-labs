import { version as rendererVersion } from '../package.json';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import Reconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority } from 'react-reconciler/constants';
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

import { normalizeOptions, resolveOptions } from './option-data.js';
import { createSDK } from './sdk.js';
import { modules as libraries, sdkConfig } from 'runtime:modules';
const modules = Object.freeze({ react: React, 'react/jsx-runtime': jsxRuntime, ...libraries });
let nextNode = 0;
let priority = DefaultEventPriority;
const noop = () => {};

function add(parent, node, before) {
  remove(parent, node);
  const index = before ? parent.children.indexOf(before) : -1;
  parent.children.splice(index < 0 ? parent.children.length : index, 0, node);
}
function remove(parent, node) {
  const index = parent.children.indexOf(node);
  if (index >= 0) parent.children.splice(index, 1);
}
const context = Object.freeze({});
const renderer = Reconciler({
  rendererPackageName: 'artifact-worker',
  rendererVersion,
  supportsMutation: true,
  isPrimaryRenderer: true,
  getRootHostContext: () => context,
  getChildHostContext: () => context,
  createInstance(tag, props) {
    if (!tags.has(tag)) throw new Error(`Unsupported preview element <${String(tag).slice(0, 50)}>.`);
    return { id: ++nextNode, tag, props, children: [], hidden: false };
  },
  createTextInstance: (text) => ({ id: ++nextNode, text }),
  appendInitialChild: add,
  appendChild: add,
  appendChildToContainer: add,
  insertBefore: add,
  insertInContainerBefore: add,
  removeChild: remove,
  removeChildFromContainer: remove,
  clearContainer: (node) => {
    node.children = [];
  },
  shouldSetTextContent: () => false,
  finalizeInitialChildren: () => false,
  commitUpdate: (node, _tag, _old, props) => {
    node.props = props;
  },
  commitTextUpdate: (node, _old, text) => {
    node.text = text;
  },
  hideInstance: (node) => {
    node.hidden = true;
  },
  unhideInstance: (node) => {
    node.hidden = false;
  },
  hideTextInstance: (node) => {
    node.hidden = true;
  },
  unhideTextInstance: (node) => {
    node.hidden = false;
  },
  getPublicInstance: () => null,
  prepareForCommit: () => null,
  resetAfterCommit: (container) => container.paint(),
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  noTimeout: -1,
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,
  setCurrentUpdatePriority: (value) => {
    priority = value;
  },
  getCurrentUpdatePriority: () => priority,
  resolveUpdatePriority: () => priority || DefaultEventPriority,
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent: noop,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1,
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  getSuspendedCommitReason: () => null,
  NotPendingTransition: null,
  resetFormInstance: noop,
  requestPostPaintCallback: (cb) => setTimeout(() => cb(performance.now()), 0),
  detachDeletedInstance: noop,
});

function snapshot(root, handlers) {
  let count = 0;
  let size = 0;
  function limited(text, limit = 512) {
    size += Math.min(text.length, limit);
    if (size > 48_000) throw new Error('The preview text is too large.');
    return text.slice(0, limit);
  }
  function nodeJSON(node, depth) {
    if (++count > 500 || depth > 24) throw new Error('The preview exceeds 500 nodes or 24 levels.');
    if (!node.tag) return { id: node.id, text: node.hidden ? '' : limited(node.text, 4_096) };
    const props = {};
    for (const key of stringProps)
      if (typeof node.props[key] === 'string') props[key] = limited(node.props[key]);
    for (const [field, { names, limit }] of Object.entries(inspectionProps)) {
      for (const name of names) {
        const value = node.props[name];
        if (typeof value !== 'string' || !value.trim()) continue;
        props[field] = limited(value.trim(), limit);
        break;
      }
    }
    for (const key of boolProps) if (typeof node.props[key] === 'boolean') props[key] = node.props[key];
    for (const key of ['value', 'defaultValue']) {
      if (typeof node.props[key] === 'string' || Number.isFinite(node.props[key]))
        props[key] = limited(String(node.props[key]), 4_096);
    }
    if (
      (node.tag === 'input' && inputTypes.has(node.props.type)) ||
      (node.tag === 'button' && buttonTypes.has(node.props.type))
    )
      props.type = node.props.type;
    const rawStyle = node.props.style;
    if (rawStyle && typeof rawStyle === 'object') {
      const clean = {};
      for (const key of styleProps) {
        let value = rawStyle[key];
        if (Number.isFinite(value))
          value +=
            ['flexGrow', 'fontWeight', 'lineHeight', 'opacity'].includes(key) || value === 0 ? '' : 'px';
        if (isStyleValue(value)) clean[key] = limited(value, 160);
      }
      props.style = clean;
    }
    const listening = [];
    for (const event of events) {
      const handler = node.props[`on${event[0].toUpperCase()}${event.slice(1)}`];
      if (typeof handler === 'function') {
        handlers.set(`${node.id}:${event}`, handler);
        listening.push(event);
      }
    }
    return {
      id: node.id,
      tag: node.tag,
      props,
      listening,
      hidden: node.hidden,
      children: node.children.map((child) => nodeJSON(child, depth + 1)),
    };
  }
  return root.children.map((node) => nodeJSON(node, 1));
}

// The generated program is appended to this worker, never evaluated in the editor or iframe Window.
self.__artifactStart = (program) => {
  delete self.__artifactStart;
  self.addEventListener(
    'message',
    ({ data, ports }) => {
      if (data?.type !== 'start' || ports.length !== 1) return;
      const port = ports[0];
      const send = port.postMessage.bind(port);
      let nextRequest = 0;
      let failed = false;
      let handlers = new Map();
      const pending = new Map();
      const report = (error) => {
        if (failed) return;
        failed = true;
        const message = error instanceof Error ? error.message : String(error);
        send({ type: 'runtime-error', error: (message || 'The artifact stopped.').slice(0, 500) });
      };
      self.addEventListener('error', (event) => {
        event.preventDefault();
        report(event.error ?? event.message);
      });
      self.addEventListener('unhandledrejection', (event) => {
        event.preventDefault();
        report(event.reason);
      });
      const rpc = async (method, fields) => {
        if (pending.size >= 16) throw new Error('Too many pending KV requests.');
        const id = ++nextRequest;
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          send({ type: 'rpc', id, method, ...fields });
        });
      };
      const Values = React.createContext({});
      let schema = {};
      let render;
      function useOptions(input) {
        const definitions = normalizeOptions(input);
        const overrides = React.useContext(Values);
        // Report only committed schemas, not abandoned concurrent renders.
        React.useLayoutEffect(() => {
          schema = input;
          return () => {
            schema = {};
          };
        });
        return resolveOptions(definitions, overrides);
      }
      const sdk = createSDK(sdkConfig, rpc, useOptions);
      port.onmessage = ({ data: message }) => {
        if (message.type === 'ping') {
          send({ type: 'pong' });
          return;
        }
        if (failed) return;
        if (message.type === 'update') render(message.props, message.values);
        if (message.type === 'result') {
          const request = pending.get(message.id);
          if (!request) return;
          pending.delete(message.id);
          if (message.ok) request.resolve(message.value);
          else request.reject(new Error(message.error));
        }
        if (message.type === 'event') {
          const handler = handlers.get(`${message.id}:${message.event}`);
          if (!handler) return;
          const target = Object.freeze({ value: message.value, checked: message.checked });
          try {
            Promise.resolve(
              handler({ type: message.event, target, currentTarget: target, preventDefault: noop }),
            ).catch(report);
          } catch (error) {
            report(error);
          }
        }
      };
      const surface = {
        children: [],
        paint() {
          if (failed) return;
          try {
            const next = new Map();
            const tree = snapshot(surface, next);
            handlers = next;
            send({ type: 'paint', tree, schema });
          } catch (error) {
            report(error);
          }
        },
      };
      // Defer the first paint until after the initial passive effects ran, so an effect
      // that immediately throws does not replace a working revision.
      let painted = false;
      let firstPaintScheduled = false;
      const paint = surface.paint;
      surface.paint = () => {
        // resetAfterCommit runs before layout effects. Snapshot after those effects.
        if (painted) return queueMicrotask(paint);
        if (firstPaintScheduled) return;
        firstPaintScheduled = true;
        setTimeout(() => {
          try {
            renderer.flushPassiveEffects();
            renderer.flushSyncWork();
            painted = true;
            paint();
          } catch (error) {
            report(error);
          }
        }, 0);
      };
      try {
        const module = { exports: {} };
        program(module, module.exports, (name) => {
          if (Object.hasOwn(sdk, name)) return sdk[name];
          if (Object.hasOwn(modules, name)) return modules[name];
          throw new Error('Not a configured library.');
        });
        const { component, props, values } = data;
        const App = Object.hasOwn(module.exports, component) && module.exports[component];
        if (typeof App !== 'function')
          throw new Error(
            component === 'default'
              ? 'Export a default React component, for example: export default function App() { … }'
              : `Expected an exported function component named ${component}.`,
          );
        const root = renderer.createContainer(
          surface,
          ConcurrentRoot,
          null,
          false,
          null,
          'artifact-',
          report,
          noop,
          report,
          noop,
        );
        render = (props, values) => {
          const tree = React.createElement(Values.Provider, { value: values }, React.createElement(App, props));
          renderer.updateContainer(tree, root, null, null);
        };
        render(props, values);
      } catch (error) {
        report(error);
      }
    },
    { once: true },
  );
};
