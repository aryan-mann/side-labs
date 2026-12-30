import { FORMAT, freeze, versions, validateAccess } from './contract.js';
import { availableHelpers } from './helpers.js';
import ts from 'typescript';

export function compile(source, config, access = {}) {
  const imports = new Set();
  const allowed = new Set([
    'react',
    '@artifact/sdk',
    '@artifacts/theme',
    '@artifacts/options',
    '@artifacts/ui',
    ...config.libraries.map((l) => l.name),
  ]);
  if (access.identity) allowed.add('@artifacts/identity');
  if (access.browserStorage) allowed.add('@artifact/browser');
  if (access.kv) allowed.add('@artifacts/kv');
  for (const name of Object.keys(access.methods ?? {})) allowed.add('@artifacts/' + name);
  if (typeof source !== 'string' || source.length > 32_768)
    throw new Error('Keep the source under 32,768 characters.');
  const file = ts.createSourceFile('Artifact.tsx', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const format = (message, node) => {
    const { line, character } = file.getLineAndCharacterOfPosition(node);
    return `${message} (line ${line + 1}, column ${character + 1})`;
  };
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const mod = node.moduleSpecifier;
      if (!ts.isStringLiteral(mod) || !allowed.has(mod.text)) {
        const message =
          ts.isStringLiteral(mod) && (mod.text.startsWith('@artifacts/') || mod.text === '@artifact/browser')
            ? `Missing grant for ${mod.text}`
            : 'Only react and @artifact/sdk, granted @artifacts modules or a configured library are available';
        throw new Error(format(message, mod.getStart(file)));
      }
      if (mod.text.startsWith('@artifacts/') || mod.text === '@artifact/browser') {
        const name = mod.text === '@artifact/browser' ? mod.text : mod.text.slice(11);
        const clause = node.importClause;
        if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings))
          throw new Error(format('Use named imports for artifact modules', mod.getStart(file)));
        const builtins = {
          kv: ['kv', 'useKV'],
          '@artifact/browser': ['storage', 'useBrowserStorage', 'browser', 'useBrowser'],
          identity: ['identity', 'useIdentity'],
          theme: ['theme', 'useTheme'],
          options: ['useOptions'],
          ui: ['Button', 'Card', 'Input'],
        };
        const methods = [...(builtins[name] ?? access.methods?.[name] ?? [])];
        methods.push(...availableHelpers(name, methods).map(([key]) => key));
        for (const item of clause.namedBindings.elements) {
          const key = (item.propertyName ?? item.name).text;
          if (name === 'identity' && key === 'Identity' && (item.isTypeOnly || clause.isTypeOnly)) continue;
          if (!methods.includes(key))
            throw new Error(format(`${key} is not available from ${mod.text}`, item.getStart(file)));
        }
      }
      imports.add(mod.text);
    }
    if (
      ts.isImportEqualsDeclaration(node) ||
      node.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword)
    ) {
      throw new Error(format('Use a static import from react or @artifact/sdk', node.getStart(file)));
    }
    ts.forEachChild(node, visit);
  }
  if (!file.parseDiagnostics.length) visit(file);
  const result = ts.transpileModule(source, {
    fileName: 'Artifact.tsx',
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      allowImportingTsExtensions: false,
      removeComments: true,
    },
  });
  const error = result.diagnostics?.find((item) => item.category === ts.DiagnosticCategory.Error);
  if (error)
    throw new Error(format(ts.flattenDiagnosticMessageText(error.messageText, ' '), error.start ?? 0));
  if (result.outputText.length > 160_000) throw new Error('Compiled app exceeds 160,000 characters.');
  return {
    code: result.outputText,
    libraries: config.libraries
      .filter((l) => imports.has(l.name))
      .map(({ name, version, integrity }) => ({ name, version, ...(integrity ? { integrity } : {}) })),
  };
}

// Same artifact shape and grant validation in Node and the browser compiler worker.
export function compilePackage(config, { source, requires = {} }) {
  const access = validateAccess(config, requires);
  return freeze({
    format: FORMAT,
    source,
    ...compile(source, config, access),
    versions: versions(config, access),
    requires: access,
  });
}
