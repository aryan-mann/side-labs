import type { Access, Principal, PublicIdentity, Plugin } from './index.js';
import type { z } from 'zod';
export { z } from 'zod';
export {
  BrowserStorage,
  DemoIdentity,
  HostIdentity,
  HostKeyValueStorage,
  LocalDBKeyValueStorage,
} from './index.js';
export type { Access, Principal, PublicIdentity, Plugin } from './index.js';
export interface MethodContext {
  readonly artifactId: string;
  readonly environment: string;
  readonly profile?: PublicIdentity;
  readonly signal: AbortSignal;
}
export interface ApiScope {
  artifactId: string;
  environment: string;
  grants: Access;
  profile?: string;
  principal?: Principal;
}
export type Handler = (request: Request, scope: ApiScope) => Promise<Response>;
export function createAPI(options?: { plugins?: readonly Plugin[] }): Handler;
export type Extension = {
  kind: 'extension';
  name: string;
  description: string;
  version: string;
  methods: Readonly<Record<string, { description: string; input: object; output: object }>>;
};
export type CloudKV = {
  kind: 'kv';
  provider: 'cloudflare';
  namespace: string;
  maxValue: number;
  consistency: 'eventual';
};
type MaybeAsync<T> = T | Promise<T>;
export type MethodSpec<I extends z.ZodObject, O extends z.ZodType> = {
  input: I;
  output: O;
  description?: string;
  handler: (args: z.output<I>, context: MethodContext) => MaybeAsync<z.input<O>>;
};
export function definePlugin<
  I extends Record<string, z.ZodObject>,
  O extends Record<keyof I, z.ZodType>,
>(definition: {
  name: string;
  description: string;
  version?: string;
  methods: {
    [P in keyof I]: {
      input: I[P];
      output: O[P];
      description?: string;
      handler: (args: z.output<I[P]>, context: MethodContext) => MaybeAsync<z.input<O[P]>>;
    };
  };
}): Extension;
export function mockPlugin(
  plugin: Extension,
  handlers: Record<string, (args: Record<string, unknown>, context: MethodContext) => unknown>,
): Extension;
export interface KVBinding {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}
export function CloudflareKV(options?: {
  binding?: KVBinding;
  namespace?: string;
  maxValue?: number;
}): CloudKV;
export function CoordinatedState(): Extension;
export function Events(): Extension;
export interface DurableBinding {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(path: string, init: RequestInit): Promise<Response> };
}
export function DurableState(options: { binding: DurableBinding }): Extension;
export function DurableEvents(options: { binding: DurableBinding }): Extension;
export class ArtifactCoordinator {
  constructor(state: { storage: unknown });
  fetch(request: Request): Promise<Response>;
}
export function TextFiles(options: {
  get(scope: string, key: string, context: MethodContext): MaybeAsync<string | null>;
  put(scope: string, key: string, text: string, context: MethodContext): unknown;
}): Extension;
export type Task = { key: string; title: string; done: boolean };
export function Records(options: {
  list(scope: string, context: MethodContext): MaybeAsync<Task[]>;
  upsert(scope: string, row: Task, context: MethodContext): unknown;
}): Extension;
export function Model(options: {
  description?: string;
  generate(prompt: string, ctx: MethodContext): MaybeAsync<string>;
}): Extension;
export interface R2Binding {
  get(key: string): Promise<{ size: number; text(): Promise<string> } | null>;
  put(key: string, value: string): Promise<unknown>;
}
export interface D1Binding {
  prepare(sql: string): {
    bind(...values: (string | number)[]): { run(): Promise<unknown>; all(): Promise<{ results: unknown[] }> };
  };
}
export function R2Files(options: { binding: R2Binding }): Extension;
export const D1_SCHEMA: string;
export function D1Records(options: { binding: D1Binding }): Extension;
