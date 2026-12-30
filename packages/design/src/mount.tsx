import { createRoot } from 'react-dom/client';
import { ArtifactEditor } from './editor/index.js';
import type { HostProps, RunPreview } from './types.js';

/** For non-React hosts. Call dispose before detaching the container. */
export function mount(container: HTMLElement, props: HostProps, runPreview: RunPreview) {
  const root = createRoot(container);
  function update(next: HostProps) {
    root.render(<ArtifactEditor {...next} runPreview={runPreview} />);
  }
  update(props);
  return { update, dispose() { root.unmount(); } };
}
