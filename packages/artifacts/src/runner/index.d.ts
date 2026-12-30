import type { KVHandler } from '../index.js';
import type { PreviewControls, PreviewSession } from '../preview.js';
export type { PreviewControls, PreviewSession, Hit } from '../preview.js';
export type { Definition, Values, Primitive } from '../options.js';
export type RunnerAsset =
  | 'runner.html'
  | 'parent.mjs'
  | 'runner.mjs'
  | 'runtime.mjs'
  | 'compiler.js'
  | 'headers.json'
  | 'builder.md'
  | 'artifacts.d.ts';
/** Generate a same-origin runner; defaults to zero-grant previews. Apply headers.json to runner.html only. */
export function buildRunner(options?: {
  /** Remove the default inset around the rendered surface. */
  edgeToEdge?: boolean;
  storage?: boolean;
  browserStorage?: boolean;
}): Promise<Readonly<Record<RunnerAsset, string>>>;
/** Public shape of the generated parent.mjs browser module, not the Node builder. */
export interface PreviewParent {
  runPreview(
    container: HTMLElement,
    options: PreviewControls & {
      source: string;
      /** Only for a saved, host-authorized run of the storage-enabled build. */
      kv?: KVHandler;
      /** Browser target only: host-owned, stable, per-account and per-app 32-byte key (base64). */
      browserKey?: string;
      /** Up to eight explicitly approved, fully qualified global.* keys. */
      globalKeys?: readonly string[];
      onReady?: () => void;
      onError?: (message: string) => void;
      onStop?: () => void;
    },
  ): PreviewSession;
}
