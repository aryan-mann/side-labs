import { availableHelpers } from './helpers.js';
// Public, JSON-only view of each plugin. Never introspect handler functions.
export function typeOfSchema(s, depth = 0) {
  if (!s || depth > 12) return 'unknown';
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  if (s.anyOf || s.oneOf) return (s.anyOf ?? s.oneOf).map((v) => typeOfSchema(v, depth + 1)).join(' | ');
  if (Array.isArray(s.type)) return s.type.map((type) => typeOfSchema({ ...s, type }, depth + 1)).join(' | ');
  if (s.type === 'array') return `Array<${typeOfSchema(s.items, depth + 1)}>`;
  if (s.type === 'object') {
    const props = Object.entries(s.properties ?? {});
    if (!props.length) return 'Record<string, never>';
    return (
      '{ ' +
      props
        .map(
          ([k, v]) =>
            `${JSON.stringify(k)}${s.required?.includes(k) ? '' : '?'}: ${typeOfSchema(v, depth + 1)}`,
        )
        .join('; ') +
      ' }'
    );
  }
  if (s.type === 'integer') return 'number';
  return ['number', 'boolean', 'null', 'string'].includes(s.type) ? s.type : 'unknown';
}
export function methodType(key, method) {
  return `export function ${key}(args${method.input.required?.length ? '' : '?'}: ${typeOfSchema(method.input)}): Promise<${typeOfSchema(method.output)}>;`;
}
export function generateTypes(config) {
  const modules = {
    options: `type RangeSpec = { value: number; min?: number; max?: number; step?: number };
type Primitive = string | boolean | number;
type OptionValue<V> = V extends readonly string[] ? V[number]
  : V extends string ? string : V extends boolean ? boolean : number;
type Schema<T> = { [K in keyof T]: T[K] | (T[K] extends number ? RangeSpec : T[K] extends string ? readonly T[K][] : never) };
export function useOptions<T extends { [K in keyof T]: Primitive } = never>(
  schema: [T] extends [never] ? never : Schema<T>
): T;
export function useOptions<const S extends Record<string, Primitive | RangeSpec | readonly string[]>>(
  schema: S
): { -readonly [K in keyof S]: OptionValue<S[K]> };`,
    theme: `export const theme: Readonly<{accent:string; background:string; ink:string}>;\nexport function useTheme():typeof theme;`,
    ui: `import type {ComponentType, ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes} from 'react';
export const Button: ComponentType<ButtonHTMLAttributes<HTMLButtonElement>>;
export const Card: ComponentType<HTMLAttributes<HTMLElement>>;
export const Input: ComponentType<InputHTMLAttributes<HTMLInputElement>>;`,
  };
  for (const p of config.plugins) {
    if (p.kind === 'identity')
      modules.identity = `export type Identity = { id: string; name: string; demo: ${p.provider === 'demo'} };
export function identity():Promise<Identity>;
export function useIdentity():Identity | null;`;
    if (p.kind === 'kv' || p.kind === 'browserStorage') {
      const browser = p.kind === 'browserStorage';
      modules[browser ? '@artifact/browser' : 'kv'] = `export const ${browser ? 'storage' : 'kv'}: {
  get<T = unknown>(key:string):Promise<T | undefined>;
  set<T>(key:string, value:T):Promise<null>;
  delete(key:string):Promise<null>;
};
export function ${browser ? 'useBrowserStorage' : 'useKV'}<T>(key:string, initial:T):[T, (next:T)=>Promise<boolean>, {loading:boolean; saving:boolean; error:string|null}];`;
    }
    if (p.kind === 'extension') {
      modules[p.name] = Object.entries(p.methods)
        .map(([key, m]) => methodType(key, m))
        .join('\n');
      for (const [, helper] of availableHelpers(p.name, Object.keys(p.methods)))
        modules[p.name] += '\n' + helper.type;
    }
  }
  return (
    '// Generated for this runtime. React and optional third-party packages provide their own types.\n' +
    Object.entries(modules)
      .map(
        ([name, body]) =>
          `declare module "${name === '@artifact/browser' ? name : '@artifacts/' + name}" {\n${body}\n}`,
      )
      .join('\n\n') +
    '\n'
  );
}
export function extensionPage(p) {
  const entries = Object.entries(p.methods);
  const extra = availableHelpers(p.name, Object.keys(p.methods))
    .map(
      ([name, helper]) =>
        `For ${name}, request \`${JSON.stringify({ methods: { [p.name]: helper.methods } })}\`.\n\n\`\`\`ts\n${helper.type}\n\`\`\``,
    )
    .join('\n\n');
  return (
    `Version ${p.version}. ${p.description}\n\nUse a named import: \`import { ${entries[0][0]} } from '@artifacts/${p.name}'\`. Request only the methods you need, for example: \`${JSON.stringify({ methods: { [p.name]: [entries[0][0]] } })}\`. The host must grant them. Calls are asynchronous, may be rejected and wait for first render. Do not blindly retry writes.\n\n${extra}\n\n` +
    entries
      .map(
        ([key, m]) =>
          `## ${key}\n\n${m.description}\n\n\`\`\`ts\n${methodType(key, m)}\n\`\`\`\n\nInput: \`${JSON.stringify(m.input)}\`\n\nOutput: \`${JSON.stringify(m.output)}\``,
      )
      .join('\n\n')
  );
}
