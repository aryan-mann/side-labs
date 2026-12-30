import ts from 'typescript';

function bindsSetup(name: ts.BindingName): boolean {
  return ts.isIdentifier(name) ? name.text === 'setup' : name.elements.some(e => ts.isBindingElement(e) && bindsSetup(e.name));
}

function conflicts(item: ts.Statement) {
  if (ts.isVariableStatement(item)) return item.declarationList.declarations.some(d => bindsSetup(d.name));
  if (ts.isImportDeclaration(item)) {
    const clause = item.importClause;
    const names = clause?.namedBindings;
    return clause?.name?.text === 'setup' || (names && (ts.isNamespaceImport(names)
      ? names.name.text === 'setup' : names.elements.some(e => e.name.text === 'setup')));
  }
  if (ts.isExportDeclaration(item) && item.exportClause && ts.isNamedExports(item.exportClause)) {
    return item.exportClause.elements.some(e => e.name.text === 'setup');
  }
  return (ts.isFunctionDeclaration(item) || ts.isClassDeclaration(item) || ts.isEnumDeclaration(item) ||
    ts.isModuleDeclaration(item) || ts.isImportEqualsDeclaration(item)) && item.name?.text === 'setup';
}

/** A setup is data, except for exported component references. Never import the user's module. */
export function readSource(source: string) {
  if (source.length > 32_768) throw new Error('Keep the artifact under 32,768 characters.');
  const file = ts.createSourceFile('Design.tsx', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  // Do not save against a recovered (incomplete) syntax tree while editing the source.
  if ('parseDiagnostics' in file && Array.isArray(file.parseDiagnostics) && file.parseDiagnostics.length) {
    const first = file.parseDiagnostics[0];
    const loc = file.getLineAndCharacterOfPosition(first.start ?? 0);
    throw new Error(`${ts.flattenDiagnosticMessageText(first.messageText, ' ')} (line ${loc.line + 1})`);
  }
  const exports = new Set<string>();
  let statement: ts.VariableStatement | undefined;
  let root: ts.ObjectLiteralExpression | undefined;
  for (const item of file.statements) {
    if (!ts.canHaveModifiers(item)) continue;
    const modifiers = ts.getModifiers(item);
    if (!modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(item)) {
      if (modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) exports.add('default');
      else if (item.name) exports.add(item.name.text);
    }
    if (!ts.isVariableStatement(item)) continue;
    for (const decl of item.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name)) continue;
      if (decl.name.text !== 'setup') {
        if (decl.initializer) exports.add(decl.name.text);
        continue;
      }
      if (root || !(item.declarationList.flags & ts.NodeFlags.Const) || !decl.initializer ||
          item.declarationList.declarations.length !== 1) {
        throw new Error('Use a single export const setup = { … } declaration.');
      }
      statement = item;
      root = object(decl.initializer);
    }
  }
  const setupTaken = file.statements.some(item => item !== statement && conflicts(item));
  if (root && setupTaken) throw new Error('Conflicting setup declarations.');
  return { exports, statement, root, setupTaken };
}

export function unwrap(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    expr = expr.expression;
  }
  return expr;
}

export function object(expr: ts.Expression) {
  const node = unwrap(expr);
  if (!ts.isObjectLiteralExpression(node)) throw new Error('Expected an object literal in setup.');
  return node;
}

export function fields(expr: ts.Expression, allowed?: string[]) {
  const result = new Map<string, ts.Expression>();
  for (const p of object(expr).properties) {
    if (!ts.isPropertyAssignment(p) || (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name))) {
      throw new Error('Use plain key: value properties in setup.');
    }
    const key = p.name.text;
    if (['__proto__', 'constructor', 'prototype'].includes(key) || result.has(key) || (allowed && !allowed.includes(key))) {
      throw new Error(`Unexpected or repeated setup key: ${key}`);
    }
    result.set(key, unwrap(p.initializer));
  }
  return result;
}

export function list(expr: ts.Expression | undefined, label: string) {
  if (!expr || !ts.isArrayLiteralExpression(expr) || !expr.elements.length) {
    throw new Error(`Expected a non-empty ${label} array.`);
  }
  return expr.elements.map(unwrap);
}

export function literal(expr: ts.Expression, depth = 0): unknown {
  if (depth > 4) throw new Error('Too many nested objects in setup.');
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isNumericLiteral(expr)) return Number(expr.text);
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(expr.operand)) return -Number(expr.operand.text);
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isArrayLiteralExpression(expr)) return expr.elements.map(e => literal(unwrap(e), depth + 1));
  if (ts.isObjectLiteralExpression(expr)) return Object.fromEntries([...fields(expr)].map(([key, e]) => [key, literal(e, depth + 1)]));
  throw new Error('Use static strings, numbers, booleans, arrays or objects in setup.');
}
