import { AppRuntime, BrowserStorage, type Access } from '@side-labs/artifacts';
import { buildRunner, type PreviewParent } from '@side-labs/artifacts/runner';
import { storage, useBrowserStorage } from '@artifact/browser';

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
