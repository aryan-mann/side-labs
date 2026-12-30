export type Primitive = string | number | boolean;
export type Values = Record<string, Primitive>;
export interface Definition {
  type: 'text' | 'color' | 'number' | 'range' | 'boolean' | 'select';
  value: Primitive;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}
/** Validate a useOptions schema and return fresh definitions. Throws on malformed data. */
export function normalizeOptions(schema: unknown): Record<string, Definition>;
/** Apply compatible overrides to normalized option defaults. */
export function resolveOptions(definitions: Record<string, Definition>, overrides: Values): Values;
