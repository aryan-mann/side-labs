import type { Access, Contract, Package } from './index.js';
/** Compile TSX without executing it; the trusted host still checks the package at mount. */
export function compile(
  source: string,
  config: Contract,
  access?: Access,
): Pick<Package, 'code' | 'libraries'>;
export function compilePackage(config: Contract, input: { source: string; requires?: Access }): Package;
