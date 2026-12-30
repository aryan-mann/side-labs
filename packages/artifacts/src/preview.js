import { previewValues } from './option-data.js';

// The same narrow, data-only interface at both host entry points. Snapshot
// inputs immediately; changes before the port opens replace the initial data.
export function previewControls({ component = 'default', props = {}, values = {} }, send) {
  if (typeof component !== 'string' || !component.length || component.length > 32_768)
    throw new Error('Expected a component export name.');
  const initial = { component, props: previewValues(props), values: previewValues(values) };
  const controls = {
    setProps(next) {
      initial.props = previewValues(next);
      send({ type: 'props', props: initial.props });
    },
    setValues(next) {
      initial.values = previewValues(next);
      send({ type: 'values', values: initial.values });
    },
    inspectAt(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Expected finite coordinates.');
      send({ type: 'inspect', x, y });
    },
    highlight(node) {
      if (node !== null && !Number.isSafeInteger(node)) throw new Error('Expected a node ID or null.');
      send({ type: 'highlight', node });
    },
  };
  return { initial, controls };
}
