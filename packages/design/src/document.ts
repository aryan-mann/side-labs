import ts from 'typescript';
import { normalizeOptions, resolveOptions } from '@side-labs/artifacts/options';
export { resolveOptions };
import { fields, list, literal, readSource } from './setup.js';
import type { Board, DocumentModel, Page, Values } from './types.js';

type Fields = ReturnType<typeof fields>;
function title(expr: ts.Expression | undefined, fallback: string) {
  if (!expr) return fallback;
  const value = literal(expr);
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new Error('Use a nonempty name up to 200 characters.');
  return value;
}
function coordinate(entry: Fields, key: string, fallback: number, min = -100_000, max = 100_000) {
  const node = entry.get(key);
  if (!node) return fallback;
  const n = literal(node);
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`Board ${key} must be between ${min} and ${max}.`);
  return n;
}
function values(expr?: ts.Expression) {
  const result: Values = {};
  if (expr) for (const [key, node] of fields(expr)) {
    const value = literal(node);
    if (['key', 'ref'].includes(key) || (typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value)))) {
      throw new Error(`Invalid option value: ${key}`);
    }
    result[key] = value;
  }
  return result;
}

function read(source: string) {
  const parsed = readSource(source);
  const setup: Fields = parsed.root ? fields(parsed.root, ['pages', 'boards', 'options', 'values', 'defaults']) : new Map();
  const schema = setup.get('options');
  const options = schema ? normalizeOptions(literal(schema)) : {};
  const shared = values(setup.get('values'));
  const resolved = resolveOptions(options, shared);
  for (const [key, value] of Object.entries(shared)) {
    if (!Object.hasOwn(options, key) || resolved[key] !== value) throw new Error(`Invalid shared setting: ${key}`);
  }
  const explicit = setup.has('pages') || setup.has('boards');
  const nodes = new Map<string, ts.Expression>();
  const pages: Page[] = [];
  if (!explicit) {
    pages.push({title: 'Preview', boards: [{id: 'default', component: 'default', title: 'Preview', x: 0, y: 0,
      width: 960, height: 640, options: values(setup.get('defaults'))}]});
  } else {
    if (setup.has('defaults') || (setup.has('pages') && setup.has('boards'))) throw new Error('Use either pages or boards, not both or defaults.');
    const entries = setup.has('pages') ? list(setup.get('pages'), 'pages').map(p => fields(p, ['title', 'boards'])) : [setup];
    for (const [index, page] of entries.entries()) {
      const boards: Board[] = [];
      const elements = list(page.get('boards'), 'boards');
      const columns = Math.ceil(Math.sqrt(elements.length));
      let left = 0, top = 0, bottom = 0;
      for (const [i, expr] of elements.entries()) {
        if (nodes.size >= 32) throw new Error('Use at most 32 boards per file.');
        const simple = ts.isIdentifier(expr);
        const config: Fields = simple ? new Map() : fields(expr, ['component', 'title', 'id', 'x', 'y', 'width', 'height', 'options']);
        const ref = simple ? expr : config.get('component');
        if (!ref || !ts.isIdentifier(ref) || !parsed.exports.has(ref.text)) throw new Error('Reference a named exported component in boards.');
        const component = ref.text;
        const id = title(config.get('id'), `${component}-${index + 1}-${i + 1}`);
        if (nodes.has(id)) throw new Error(`Duplicate board id: ${id}`);
        nodes.set(id, expr);
        if (i % columns === 0) { left = 0; top = bottom; }
        const board = {
          id, component, title: title(config.get('title'), component.replace(/([a-z0-9])([A-Z])/g, '$1 $2')),
          x: coordinate(config, 'x', left), y: coordinate(config, 'y', top),
          width: coordinate(config, 'width', 1440, 1, 8192), height: coordinate(config, 'height', 1000, 1, 8192),
          options: values(config.get('options')),
        };
        left = board.x + board.width + 80;
        bottom = Math.max(bottom, board.y + board.height + 112);
        boards.push(board);
      }
      pages.push({title: title(page.get('title'), `Page ${index + 1}`), boards});
    }
  }
  return { parsed, nodes, model: { pages, options, values: shared, explicit } satisfies DocumentModel };
}

export function parseDocument(source: string): DocumentModel { return read(source).model; }

/** Keep the runner source identical while editing board metadata. */
export function previewSource(source: string): string {
  const { statement } = readSource(source);
  return (statement ? source.slice(0, statement.getStart()) + source.slice(statement.end) : source).trimEnd();
}

/** Preserve the component code, comments and untouched board definitions byte for byte. */
export function saveDocument(source: string, next: DocumentModel): string {
  const { parsed, model, nodes } = read(source);
  const edits: {start: number; end: number; text: string}[] = [];
  const stringify = JSON.stringify;
  const same = (a: unknown, b: unknown) => stringify(a) === stringify(b);
  function patch(object: ts.ObjectLiteralExpression, changes: Record<string, unknown>) {
    const existing = fields(object);
    const add = [];
    for (const [key, value] of Object.entries(changes)) {
      const current = existing.get(key);
      const text = stringify(value);
      if (current) edits.push({start: current.getStart(), end: current.end, text});
      else add.push(`${key}: ${text}`);
    }
    if (add.length) {
      const start = object.getStart() + 1;
      edits.push({start, end: start, text: ` ${add.join(', ')}, `});
    }
  }
  const rootChanges: Record<string, unknown> = {};
  if (!same(model.values, next.values)) rootChanges.values = next.values;
  if (next.pages.length !== model.pages.length || next.explicit !== model.explicit || !same(next.options, model.options)) {
    throw new Error('Change the document structure in the source file.');
  }
  for (const [index, page] of model.pages.entries()) {
    const revised = next.pages[index];
    if (revised.title !== page.title || revised.boards.length !== page.boards.length) throw new Error('Change pages in the source file.');
    // Auto-layout uses the preceding board's bounds. Once the user edits geometry,
    // freeze positions on this page so a reload does not move unrelated neighbors.
    const pin = page.boards.some((b, i) => (['x', 'y', 'width', 'height'] as const).some(
      k => b[k] !== revised.boards[i][k]));
    for (const [i, old] of page.boards.entries()) {
      const board = revised.boards[i];
      if (old.component !== board.component || old.id !== board.id) throw new Error('Change component references in the source file.');
      if (!model.explicit) {
        if (!same(old.options, board.options)) rootChanges.defaults = board.options;
        continue;
      }
      const changes: Record<string, unknown> = {};
      for (const key of ['title','x','y','width','height','options'] as const) {
        if (!same(old[key], board[key])) changes[key] = board[key];
      }
      const node = nodes.get(board.id)!;
      if (pin) {
        const keys = ts.isObjectLiteralExpression(node) ? fields(node) : undefined;
        if (!keys?.has('x')) changes.x = board.x;
        if (!keys?.has('y')) changes.y = board.y;
      }
      if (!Object.keys(changes).length) continue;
      if (ts.isObjectLiteralExpression(node)) patch(node, changes);
      else {
        const props = Object.entries(changes).map(([k,v]) => `${k}: ${stringify(v)}`);
        edits.push({start: node.getStart(), end: node.end, text: `{ component: ${node.getText()}, ${props.join(', ')} }`});
      }
    }
  }
  if (Object.keys(rootChanges).length) {
    if (parsed.root) patch(parsed.root, rootChanges);
    else if (parsed.setupTaken) throw new Error('Rename the existing setup binding before saving options.');
    else edits.push({start:source.length, end:source.length, text:`\nexport const setup = ${stringify(rootChanges)};\n`});
  }
  const result = edits.sort((a,b) => b.start - a.start).reduce((s,e) => s.slice(0,e.start) + e.text + s.slice(e.end), source);
  if (result !== source) parseDocument(result);
  return result;
}
