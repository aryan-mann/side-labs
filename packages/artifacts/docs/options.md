# Configure a running preview

In the TSX, call `useOptions` once in the root component. Defaults describe controls; the hook returns **current values**. No grant or extra package is needed in the artifact.

```tsx
import { useOptions } from '@artifacts/options';

export function Notes({ owner = 'Team' }: { owner?: string }) {
  const { title, show, accent, size, variant } = useOptions({
    title: 'Notes', show: true, accent: '#FFCC66',
    size: { value: 48, min: 20, max: 90, step: 1 }, variant: ['Quiet', 'Bright'],
  });
  return show ? <h1 style={{ color: accent, fontSize: size }}>{owner}: {title} · {variant}</h1> : null;
}
```

The generated `artifacts.d.ts` infers `number` for `size` and `'Quiet' | 'Bright'` for `variant`. For an explicit result shape, use e.g. `useOptions<{ size: number }>({ size: { value: 48, min: 20, max: 90 } })`. In host code, `normalizeOptions(schema)` from `@side-labs/artifacts/options` validates static data with the same rules. It never compiles TSX. Invalid schemas throw.

- Strings are text, except six-digit `#RRGGBB` colors. Booleans and finite numbers are direct defaults. A nonempty string array defines a select with the first item selected.
- `{ value: number, min?, max?, step? }` is a range when both bounds are supplied, otherwise a number. The default must be in bounds; step must be positive.
- Use plain records with nonempty keys. `key`, `ref`, `constructor`, `prototype` and `__proto__` are reserved. Per record: up to 500 fields, up to 500 entries per choice list, and a combined budget of 32,768 UTF-16 units for field names and strings (including one unit per name or string).

In the host, `runPreview` returns a session immediately. `component` defaults to `'default'`. Use `buildRunner({ edgeToEdge: true })` to omit the runner's usual padding. Keep all assets and headers from that build together.

```js
const session = runPreview(container, {
  source, component: 'Notes', props: { owner: 'Rae' }, values: { size: 32 },
  onOptions(defs) { console.log(defs.size); }, // default 48, not override 32
  onInspect(hit) { session.highlight(hit?.id ?? null); },
  onReady() { session.inspectAt(20, 40); },
});
// Later, in response to host input:
session.setProps({ owner: 'Lee' });
session.setValues({ title: 'Tasks' }); // omitted size returns to 48
```

`setProps` and `setValues` each replace their complete record without remounting. Supply only strings, finite numbers and booleans. Unknown or incompatible option overrides fall back to the schema. Props and values are public input to the isolated program, never credentials or grants. The host receives fresh definitions on first paint and schema changes. Treat all returned strings as untrusted text.

`inspectAt(x, y)` uses CSS pixels relative to the preview viewport. Pass unscaled coordinates when the host applies zoom. `onInspect` receives `null` before readiness or on a miss, otherwise `{ id, tag, text, x, y, width, height }` for the rendered node. Text is whitespace-normalized and limited to 512 units. IDs are local to the run. `highlight(id)` outlines the node without intercepting input; `highlight(null)` clears it. Dispose the session when done. The host need not access the sandbox DOM. See `PreviewParent` and `PreviewSession` in `@side-labs/artifacts/runner` for the complete interface.

### Label an inspection target

```tsx
<button id="save" data-designId="save-note" data-designTitle="Save note">
  <span>Save</span><small>Shortcut: S</small>
</button>
```

A hit on **Save** reports the button's numeric `id` and bounds, with `designId: 'save-note'`, `designTitle: 'Save note'`, `elementId: 'save'` and `text: 'Save'`. Use `id` for `highlight`, never the optional strings. The nearest element with either marker wins, starting at the innermost hit. Otherwise inspection selects that innermost element. Text comes from the original hit only; containers with child elements yield empty text rather than concatenating sibling labels.

Both `data-designId` / `data-designTitle` and `data-design-id` / `data-design-title` work. These inspection-only strings are not copied to DOM attributes. The existing `id` prop provides `elementId` if present. `designId` and `elementId` are limited to 128 UTF-16 units and `designTitle` to 200. Display them as untrusted text, never as HTML or selectors.

See [Embed a preview](embedding.md#embed-a-preview) for serving requirements and cleanup.
