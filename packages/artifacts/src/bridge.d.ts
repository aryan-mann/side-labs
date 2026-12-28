import type { Contract, MountOptions } from './index.js';
export const MAX_KEYS: number;
export const MAX_VALUE: number;
type Reply = { type: 'result'; id: number } & ({ ok: true; value: unknown } | { ok: false; error: string });
/** Low-level trusted host dispatch. The host must also enforce the package link and message boundaries. */
export function createBridge(
  config: Contract,
  options: MountOptions & { signal?: AbortSignal },
): (input: unknown) => Reply | Promise<Reply> | null;
