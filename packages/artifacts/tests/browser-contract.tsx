import { AppRuntime, BrowserStorage, type Access } from '@side-labs/artifacts';
import { buildRunner, type PreviewParent } from '@side-labs/artifacts/runner';
import { storage, useBrowserStorage } from '@artifact/browser';

import { useOptions } from '@artifacts/options';
import { normalizeOptions } from '@side-labs/artifacts/options';

// Type-check an embedding host and a generated component against the real target's declarations.
const runtime = AppRuntime({ plugins: [BrowserStorage()] });
const grants: Access = { browserStorage: true };
export async function preview(
  parent: PreviewParent,
  container: HTMLElement,
  source: string,
  browserKey: string,
) {
  await buildRunner({ browserStorage: true });
  runtime.check(runtime.buildArtifact({ source, requires: grants }), grants);
  return parent.runPreview(container, { source, browserKey });
}
export function Counter() {
  const [count, save, state] = useBrowserStorage('count', 0);
  return (
    <button disabled={state.loading || state.saving} onClick={() => save(count + 1)}>
      {count}
    </button>
  );
}
export async function manual() {
  const previous = await storage.get<number>('count');
  await storage.set('count', (previous ?? 0) + 1);
  await storage.delete('count');
}

interface Settings {
  title: string;
  size: number;
  variant: 'Quiet' | 'Bright';
  show: boolean;
}
export function Configurable() {
  const schema = {
    title: 'Notes', size: { value: 48, min: 20, max: 90, step: 1 },
    variant: ['Quiet', 'Bright'], show: true,
  } as const;
  const explicit = useOptions<Settings>(schema);
  const inferred = useOptions({ ...schema, accent: '#FFCC66', count: 1, variant: ['Quiet', 'Bright'] });
  const compatible: Settings = inferred;
  const single: { variant: 'Quiet' | 'Bright' } = useOptions<{ variant: 'Quiet' | 'Bright' }>({ variant: 'Quiet' });
  // @ts-expect-error an inferred value must not silently become any or never
  inferred.count = 'invalid';
  inferred.title = 'New';
  inferred.size = 51;
  inferred.count = 2;
  inferred.show = false;
  // @ts-expect-error typed choices, not just any string
  inferred.variant = 'Other';
  // @ts-expect-error explicit interface restricts the choices too
  useOptions<Settings>({ ...schema, variant: ['Other'] });
  // @ts-expect-error reject non-primitive defaults
  useOptions({ nested: { value: 'bad' } });
  return <p>{single.variant} {compatible.title} {explicit.size} {explicit.variant}</p>;
}
export function control(parent: PreviewParent, container: HTMLElement, source: string) {
  const session = parent.runPreview(container, {
    source, component: 'Configurable', props: { label: 'Status' }, values: { show: false },
    onOptions(defs) { defs.title = normalizeOptions({ title: 'New' }).title; },
    onInspect(hit) {
      const label: string | undefined = hit?.designTitle ?? hit?.designId ?? hit?.elementId;
      if (label) session.highlight(hit?.id ?? null);
    },
  });
  session.setProps({});
  session.setValues({ size: 50 });
  session.inspectAt(15, 20);
  session.dispose();
}
