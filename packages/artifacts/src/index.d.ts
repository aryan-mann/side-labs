import type { PreviewControls, PreviewSession } from './preview.js';
import type { Extension, CloudKV, Handler } from './providers.js';
export * from './providers.js';
export interface Principal {
  id: string;
  name: string;
}
export interface PublicIdentity extends Principal {
  demo: boolean;
}
export type Library = { name: string; version: string; description?: string } & (
  | { type: 'import' }
  | { type: 'cdn'; url: string; integrity: `sha256-${string}` }
);
export type Theme = { accent: string; ink: string; background: string };
export interface ActionDefinition {
  name: string;
  description: string;
  parameters?: Readonly<Record<string, 'string' | 'number' | 'boolean'>>;
}
export interface StorageOptions {
  namespace?: string;
  maxKeys?: number;
  maxValue?: number;
}
export type Plugin =
  | { kind: 'browserStorage'; maxValue: number; maxKeys: number }
  | { kind: 'identity'; provider: 'demo'; profiles: readonly PublicIdentity[] }
  | { kind: 'identity'; provider: 'host' }
  | Extension
  | CloudKV
  | { kind: 'kv'; provider: 'callback'; maxValue: number }
  | ({ kind: 'kv'; provider: 'local' } & Required<StorageOptions>)
  | ({ kind: 'action' } & Required<ActionDefinition>);
export interface Options {
  root?: string;
  libraries?: readonly Library[];
  plugins?: readonly Plugin[];
  theme?: Partial<Theme>;
  /** Trusted host CSS, never generated TSX. */
  css?: string;
  /** Build-only, single-file ESM bytes; refuses to run without an integrity pin. */
  loadCdn?: (url: string) => Uint8Array | Promise<Uint8Array>;
}
export function DemoIdentity(options: {
  profiles: readonly Principal[];
}): Extract<Plugin, { provider: 'demo' }>;
export function BrowserStorage(): Extract<Plugin, { kind: 'browserStorage' }>;
export function HostIdentity(): Extract<Plugin, { provider: 'host' }>;
export function HostKeyValueStorage(): Extract<Plugin, { kind: 'kv'; provider: 'callback' }>;
export function LocalDBKeyValueStorage(
  options?: StorageOptions,
): Extract<Plugin, { kind: 'kv'; provider: 'local' }>;
export function ReadAction(options: ActionDefinition): Extract<Plugin, { kind: 'action' }>;
export interface Access {
  browserStorage?: boolean;
  identity?: boolean;
  kv?: { scope: 'shared' | 'personal'; writers: 'all' | readonly string[] } | null;
  actions?: readonly string[];
  methods?: Readonly<Record<string, readonly string[]>>;
}
export interface Package {
  format: 'artifact/1';
  source?: string;
  code: string;
  libraries: readonly { name: string; version: string; integrity?: string }[];
  requires: Access;
  versions?: Readonly<Record<string, string>>;
}
export interface Contract {
  format: 'artifact/1';
  libraries: readonly {
    name: string;
    type: 'cdn' | 'import';
    version: string;
    description: string;
    integrity?: string;
  }[];
  plugins: readonly Plugin[];
  theme: Theme;
}
export type KVRequest =
  | { method: 'get' | 'delete'; key: string }
  | { method: 'set'; key: string; json: string };
export type KVResult = { found: true; json: string } | { found: false; json: null } | null;
export type KVHandler = (request: KVRequest, signal: AbortSignal) => Promise<KVResult>;
export interface MountOptions extends PreviewControls {
  artifactId: string;
  environment: string;
  title?: string;
  api?: string;
  grants?: Access;
  /** Only for the synthetic DemoIdentity provider. */
  profile?: string;
  /** Required for HostIdentity when identity is granted. Never include tokens. */
  principal?: Principal;
  /** Bind to a trusted account/app outside the sandbox; check all grants on the server too. */
  hostKV?: KVHandler;
  /** Private browser-only binding, scoped outside the sandbox. Not an alias for hostKV. */
  browserStore?: KVHandler;
  globalKeys?: readonly string[];
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  actions?: Record<
    string,
    (
      args: Record<string, string | boolean | number>,
      context: { artifactId: string; environment: string; profile?: PublicIdentity; signal: AbortSignal },
    ) => unknown
  >;
  onReady?: () => void;
  onError?: (message: string, info: { live: boolean; removed: boolean }) => void;
}
/** Shape of the ESM returned by serveBundle(), not a Node-side execution API. */
export interface BrowserRuntime {
  readonly contract: Contract;
  mount(target: HTMLElement, pkg: Package, options: MountOptions): PreviewSession;
}
export interface Runtime {
  readonly config: Contract;
  prepare(): Promise<Readonly<{ source: string; revision: string; csp: string; frameHash: string }>>;
  serveAPI: Handler;
  generateTypes(): string;
  generateDocs(options?: { mode?: 'split' | 'single' }): {
    files: Readonly<Record<string, string>>;
    serve(filename?: string): Response;
  };
  buildArtifact(input: { source: string; requires?: Access }): Package;
  check(artifact: Package, grants?: Access): Required<Omit<Access, 'browserStorage'>> & { browserStorage?: true };
  serveBundle(options?: { revision?: string; ifNoneMatch?: string }): Promise<Response>;
  export(
    artifact: Package,
    options?: { format?: 'json' } | { format: 'html'; artifactId: string; grants?: Access },
  ): Promise<string>;
  exportHTML(artifact: Package, options: { artifactId: string; grants?: Access }): Promise<string>;
}
export function AppRuntime(options?: Options): Runtime;

export function registerBuilderResources(server: { registerResource: Function }, runtime: Runtime): void;
