import { fromMarkdown } from 'mdast-util-from-markdown';
import { toMarkdown } from 'mdast-util-to-markdown';
import { mdxFromMarkdown, mdxToMarkdown } from 'mdast-util-mdx';
import { mdxjs } from 'micromark-extension-mdxjs';
import { gfmTaskListItem } from 'micromark-extension-gfm-task-list-item';
import { gfmTaskListItemFromMarkdown, gfmTaskListItemToMarkdown } from 'mdast-util-gfm-task-list-item';
import type { Emphasis, Link, List, ListItem, Paragraph, PhrasingContent, Root, RootContent, Strong } from 'mdast';
import { validateDocument } from '../document.js';
import type { BlockDocument, DocumentNode, Registry } from '../document.js';

export interface MarkdownOptions {
  mode?: 'markdown' | 'mdx';
  registry?: Registry;
}

type Located = Pick<Root, 'position'>;

export interface MarkdownDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  line?: number;
  column?: number;
}

export type Result<T> =
  | { ok: true; value: T; diagnostics: MarkdownDiagnostic[] }
  | { ok: false; diagnostics: MarkdownDiagnostic[] };

class InterchangeError extends Error {
  constructor(readonly diagnostic: MarkdownDiagnostic) { super(diagnostic.message); }
}

function fail(code: string, message: string, node?: Located): never {
  const start = node?.position?.start;
  throw new InterchangeError({ severity: 'error', code, message,
    ...(start && { line: start.line, column: start.column }) });
}

function errorDiagnostic(error: unknown): MarkdownDiagnostic {
  return error instanceof InterchangeError ? error.diagnostic : {
    severity: 'error', code: 'interchange-error',
    message: error instanceof Error ? error.message : String(error),
  };
}

function warning(code: string, message: string): MarkdownDiagnostic {
  return { severity: 'warning', code, message };
}

function components(options: MarkdownOptions): Map<string, string> {
  const names = new Map<string, string>();
  if (options.mode !== 'mdx') return names;
  for (const [kind, spec] of Object.entries(options.registry ?? {})) {
    const name = spec.mdxName;
    if (name === undefined) continue;
    if (!/^[A-Z][A-Za-z0-9_]*$/.test(name) || names.has(name)) {
      fail('mdx-name', `Invalid or duplicate MDX component name: ${JSON.stringify(name)}.`);
    }
    names.set(name, kind);
  }
  return names;
}

type Mark = NonNullable<DocumentNode['marks']>[number];

function readInline(children: readonly PhrasingContent[], marks: readonly Mark[] = []): DocumentNode[] {
  const result: DocumentNode[] = [];
  for (const node of children) {
    switch (node.type) {
      case 'text':
        result.push({ type: 'text', text: node.value, ...(marks.length && { marks: [...marks] }) });
        break;
      case 'inlineCode':
        if (marks.some(mark => mark.type !== 'link')) fail('code-marks', 'Code cannot be combined with strong or emphasis.', node);
        result.push({ type: 'text', text: node.value, marks: [...marks, { type: 'code' }] });
        break;
      case 'strong':
      case 'emphasis': {
        const type = node.type === 'strong' ? 'strong' : 'em';
        if (marks.some(mark => mark.type === type)) fail('repeated-mark', 'Repeated nesting of the same mark is unsupported.', node);
        for (const child of readInline(node.children, [...marks, { type }])) result.push(child);
        break;
      }
      case 'link': {
        if (node.title != null) fail('link-title', 'Markdown link titles are unsupported.', node);
        if (marks.some(mark => mark.type === 'link')) fail('repeated-mark', 'Nested links are unsupported.', node);
        if (!node.children.length) fail('empty-link', 'An empty link cannot be represented as marked text.', node);
        for (const child of readInline(node.children, [{ type: 'link', attrs: { href: node.url } }, ...marks])) result.push(child);
        break;
      }
      case 'linkReference':
        fail('reference-link', 'Markdown reference links are unsupported.', node);
      case 'break':
        if (marks.length) fail('marked-break', 'Marked hard breaks are unsupported.', node);
        result.push({ type: 'hard_break' });
        break;
      default:
        fail('unsupported-inline', `Unsupported inline syntax: ${node.type}.`, node);
    }
  }
  return normalizeRuns(result);
}

function readParagraph(node: Paragraph): DocumentNode {
  return { type: 'paragraph', content: readInline(node.children) };
}

function readListItem(item: ListItem): DocumentNode {
  const first = item.children[0];
  if (first?.type !== 'paragraph') {
    fail('list-item-start', 'A list item must start with a nonempty paragraph.', item);
  }
  return { type: 'list_item', content: item.children.map(child => {
    if (child.type === 'paragraph') return readParagraph(child);
    if (child.type === 'list') return readList(child, false);
    return fail('unsupported-list-content', `Unsupported block in a list item: ${child.type}.`, child);
  }) };
}

function readList(list: List, topLevel = true): DocumentNode {
  if (list.children.some(item => typeof item.checked === 'boolean')) {
    if (!topLevel || list.ordered) fail('task-list', 'Only top-level, unordered checklists are supported.', list);
    return { type: 'task_list', content: list.children.map(item => {
      const first = item.children[0];
      if (typeof item.checked !== 'boolean' || first?.type !== 'paragraph' || item.children.length !== 1) {
        fail('task-list', 'A checklist needs one nonempty paragraph in each checked or unchecked item.', item);
      }
      return { type: 'task_item', attrs: { checked: item.checked }, content: [readParagraph(first)] };
    }) };
  }
  const content = list.children.map(readListItem);
  return list.ordered
    ? { type: 'ordered_list', attrs: { order: list.start ?? 1 }, content }
    : { type: 'bullet_list', content };
}

// Compare a number's decimal spelling without treating rounding to binary64's
// shortest printed representation (or Infinity / -0) as lossless parsing.
function decimalKey(token: string): string {
  const [mantissa = '', exponent = '0'] = token.toLowerCase().split('e');
  const [whole = '', fraction = ''] = mantissa.replace(/^-/, '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  return `${mantissa.startsWith('-') ? '-' : ''}${digits.slice(0, end)}e${Number(exponent) - fraction.length + digits.length - end}`;
}

function parseProps(encoded: string, node: Located): Record<string, unknown> {
  if (!/^(?:[A-Za-z0-9_.!~*'()-]|%[\da-fA-F]{2})+$/.test(encoded)) {
    fail('mdx-data', 'MDX data must contain percent-encoded JSON.', node);
  }
  let decoded: string;
  let value: unknown;
  try {
    decoded = decodeURIComponent(encoded);
    value = JSON.parse(decoded);
  } catch {
    return fail('mdx-data', 'MDX data is not valid percent-encoded JSON.', node);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('mdx-data', 'MDX data must decode to a JSON object.', node);
  }

  // JSON.parse has already verified grammar; this pass detects lexical data
  // loss JSON.parse alone cannot report (duplicates and rounded numbers).
  const tokens = decoded.match(/"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}:]|true|false|null/g) ?? [];
  const keys: Set<string>[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token === '{') keys.push(new Set());
    else if (token === '}') keys.pop();
    else if (token.startsWith('"') && tokens[index + 1] === ':') {
      const key: string = JSON.parse(token);
      const scope = keys[keys.length - 1];
      if (scope?.has(key)) fail('mdx-data', `Duplicate JSON object key: ${JSON.stringify(key)}.`, node);
      scope?.add(key);
    } else if (/^[-0-9]/.test(token)) {
      const number = Number(token);
      if (!Number.isFinite(number) || Object.is(number, -0) || decimalKey(token) !== decimalKey(String(number))) {
        fail('mdx-data', `JSON number cannot round-trip without loss: ${token}.`, node);
      }
    }
  }
  return value as Record<string, unknown>;
}

function readBlock(node: RootContent, source: string, names: ReadonlyMap<string, string>): DocumentNode {
  switch (node.type) {
    case 'paragraph': return readParagraph(node);
    case 'heading':
      if (node.depth > 3) fail('heading-level', 'Only headings of levels 1–3 are supported.', node);
      return { type: 'heading', attrs: { level: node.depth }, content: readInline(node.children) };
    case 'list': return readList(node);
    case 'blockquote': {
      const first = node.children[0];
      if (node.children.length !== 1 || first?.type !== 'paragraph') {
        fail('blockquote-content', 'A Markdown blockquote must contain exactly one paragraph.', node);
      }
      return { type: 'blockquote', content: readInline(first.children) };
    }
    case 'code': {
      const start = node.position?.start;
      const lineStart = start?.offset === undefined ? undefined : start.offset - (start.column - 1);
      if (lineStart === undefined || !/^ {0,3}(?:`{3}|~{3})/.test(source.slice(lineStart, lineStart + 6))) {
        fail('code-fence', 'Only fenced Markdown code blocks are supported.', node);
      }
      if (node.meta != null) fail('code-meta', 'Fenced code block metadata is unsupported.', node);
      return { type: 'code_block', attrs: { language: node.lang ?? null },
        content: node.value ? [{ type: 'text', text: node.value }] : [] };
    }
    case 'mdxJsxFlowElement': {
      const kind = node.name === null ? undefined : names.get(node.name);
      if (kind === undefined) fail('mdx-component', `Unregistered MDX component: ${node.name ?? '(fragment)'}.`, node);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const raw = start === undefined || end === undefined ? '' : source.slice(start, end);
      if (node.children.length || !raw.endsWith('/>')) {
        fail('mdx-component', 'Only self-closing, childless MDX components at document level are supported.', node);
      }
      const attr = node.attributes[0];
      if (node.attributes.length !== 1 || attr?.type !== 'mdxJsxAttribute' || attr.name !== 'data' || typeof attr.value !== 'string') {
        return fail('mdx-attribute', 'Expected exactly one literal string attribute named data.', node);
      }
      const literal = /^<[A-Z][A-Za-z0-9_]*[ \t\r\n]+data[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')[ \t\r\n]*\/>$/.exec(raw);
      if (!literal || (literal[1] ?? literal[2]) !== attr.value) {
        fail('mdx-attribute', 'The quoted data value must contain literal encoded characters, not entities or escapes.', node);
      }
      return { type: 'visual', attrs: { kind, props: parseProps(attr.value, node) } };
    }
    default: return fail('unsupported-block', `Unsupported block syntax: ${node.type}.`, node);
  }
}

function parse(source: string, mode: MarkdownOptions['mode'], names: ReadonlyMap<string, string>): {
  document: BlockDocument;
  empty: boolean;
} {
  if (source.length > 5_000_000) fail('source-size', 'Markdown source exceeds 5 million UTF-16 code units.');
  let root: Root;
  try {
    root = fromMarkdown(source, {
      extensions: [gfmTaskListItem(), ...(mode === 'mdx' ? [mdxjs()] : [])],
      mdastExtensions: [gfmTaskListItemFromMarkdown(), ...(mode === 'mdx' ? [mdxFromMarkdown()] : [])],
    });
  } catch (error) {
    // micromark parse errors are VFileMessages; don't depend on vfile's types.
    const located = error as { line?: unknown; column?: unknown } | null;
    throw new InterchangeError({ severity: 'error', code: 'parse-error',
      message: error instanceof Error ? error.message : String(error),
      ...(typeof located?.line === 'number' && { line: located.line }),
      ...(typeof located?.column === 'number' && { column: located.column }),
    });
  }
  const empty = root.children.length === 0;
  // Micromark strips a leading BOM before computing offsets.
  const positionedSource = source.startsWith('\uFEFF') ? source.slice(1) : source;
  const content = empty ? [{ type: 'paragraph', content: [] }] : root.children.map(node => readBlock(node, positionedSource, names));
  const doc: DocumentNode = { type: 'doc', content };
  return { document: { version: needsV2(doc) ? 2 : 1, doc }, empty };
}

function needsV2(node: DocumentNode): boolean {
  return node.type === 'blockquote' || node.type === 'code_block' || node.type === 'task_list' ||
    (node.marks?.some(mark => mark.type === 'link') ?? false) || (node.content?.some(needsV2) ?? false);
}

function sortedMarks(node: DocumentNode): Mark[] {
  return [...(node.marks ?? [])].sort((a, b) => a.type < b.type ? -1 : a.type > b.type ? 1 : 0);
}

function equalMarks(a: DocumentNode, b: DocumentNode): boolean {
  const left = sortedMarks(a);
  const right = sortedMarks(b);
  return left.length === right.length && left.every((mark, i) =>
    mark.type === right[i]!.type && equalValue(mark.attrs, right[i]!.attrs));
}

function normalizeRuns(nodes: readonly DocumentNode[]): DocumentNode[] {
  const result: DocumentNode[] = [];
  for (const node of nodes) {
    const last = result[result.length - 1];
    if (node.type === 'text' && last?.type === 'text' && node.text !== '' && last.text !== '' &&
        !node.attrs && !last.attrs && !node.content && !last.content &&
        equalMarks(node, last)) {
      result[result.length - 1] = { ...last, text: (last.text ?? '') + (node.text ?? '') };
    } else result.push(node);
  }
  return result;
}

function equalValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || !a || typeof b !== 'object' || !b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  } else {
    const prototypeA: unknown = Object.getPrototypeOf(a);
    const prototypeB: unknown = Object.getPrototypeOf(b);
    if ((prototypeA !== null && prototypeA !== Object.prototype) ||
        (prototypeB !== null && prototypeB !== Object.prototype)) return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(right, key) && equalValue(left[key], right[key]));
}

// Compare the node model, not the envelope version or Markdown delimiters.
// Mark order and adjacent runs with identical mark attributes aren't semantic.
function equalNode(a: DocumentNode, b: DocumentNode): boolean {
  if (a.type !== b.type || a.text !== b.text || !equalValue(a.attrs ?? {}, b.attrs ?? {}) ||
      !equalMarks(a, b)) return false;
  const left = normalizeRuns(a.content ?? []);
  const right = normalizeRuns(b.content ?? []);
  return left.length === right.length && left.every((node, i) => equalNode(node, right[i]!));
}

function checkedDocument(document: BlockDocument, registry?: Registry): BlockDocument {
  const checked = validateDocument(document, registry);
  if (checked.version !== document.version || !equalNode(document.doc, checked.doc)) {
    fail('validation-changed-content', 'Document or registry validation would change content; no conversion was performed.');
  }
  return checked;
}

function writeInline(nodes: readonly DocumentNode[]): PhrasingContent[] {
  const result: PhrasingContent[] = [];
  const stack: (Link | Strong | Emphasis)[] = [];
  const target = () => stack[stack.length - 1]?.children ?? result;
  for (const node of normalizeRuns(nodes)) {
    const marks = (node.marks ?? []).map(mark => mark.type);
    if (node.type === 'hard_break' && !marks.length) {
      stack.length = 0;
      result.push({ type: 'break' });
      continue;
    }
    if (node.type !== 'text' || !node.text) fail('unsupported-inline', `Cannot serialize inline node: ${node.type}.`);
    const code = marks.includes('code');
    const bold = marks.includes('strong');
    const italic = marks.includes('em');
    if (new Set(marks).size !== marks.length || (code && (bold || italic)) ||
        marks.some(mark => mark !== 'link' && mark !== 'code' && mark !== 'strong' && mark !== 'em')) {
      fail('unsupported-marks', `Cannot serialize marks: ${marks.join(', ')}.`);
    }

    // Keep a link open over adjacent runs only when their destinations match.
    const open = stack[0];
    let common = 0;
    if (marks.includes('link')) {
      const href = node.marks?.find(mark => mark.type === 'link')?.attrs?.href;
      if (typeof href !== 'string') fail('link-href', 'A link requires a string href.');
      if (open?.type !== 'link' || open.url !== href) {
        const link: Link = { type: 'link', url: href, children: [] };
        result.push(link);
        stack.length = 0;
        stack.push(link);
      }
      common = 1;
    } else if (open?.type === 'link') {
      stack.length = 0;
    }
    const desired: ('strong' | 'emphasis')[] = [];
    if (bold) desired.push('strong');
    if (italic) desired.push('emphasis');
    while (common < stack.length) {
      const type = stack[common]!.type;
      if (type === 'link' || !desired.includes(type)) break;
      common++;
    }
    stack.length = common;
    for (const type of desired) {
      if (stack.some(parent => parent.type === type)) continue;
      const parent = { type, children: [] as PhrasingContent[] };
      target().push(parent);
      stack.push(parent);
    }
    target().push(code ? { type: 'inlineCode', value: node.text } : { type: 'text', value: node.text });
  }
  return result;
}

function writeParagraph(node: DocumentNode): Paragraph {
  if (!node.content?.length) fail('empty-paragraph', 'Markdown cannot preserve an empty paragraph alongside other blocks or inside a list.');
  return { type: 'paragraph', children: writeInline(node.content) };
}

function writeList(node: DocumentNode): List {
  const ordered = node.type === 'ordered_list';
  const order = node.attrs?.order;
  if (ordered && (typeof order !== 'number' || !Number.isInteger(order) || order < 0 || order > 999_999_999)) {
    fail('list-order', 'Markdown ordered lists require a starting number of 0–999999999.');
  }
  if (!node.content?.length) fail('empty-list', 'Markdown cannot preserve a list with no items.');
  const children = node.content.map((item): ListItem => {
    if (item.type !== 'list_item' || item.content?.[0]?.type !== 'paragraph') {
      fail('list-item-start', 'A list item must start with a nonempty paragraph.');
    }
    const blocks = item.content.map(child => {
      if (child.type === 'paragraph') return writeParagraph(child);
      if (child.type === 'bullet_list' || child.type === 'ordered_list') return writeList(child);
      return fail('unsupported-list-content', `Cannot serialize list item child: ${child.type}.`);
    });
    return { type: 'listItem', spread: blocks.length > 1, children: blocks };
  });
  return { type: 'list', ordered, ...(ordered && typeof order === 'number' && { start: order }),
    spread: children.some(child => child.spread), children };
}

function writeBlock(node: DocumentNode, names: ReadonlyMap<string, string>): RootContent {
  switch (node.type) {
    case 'paragraph': return writeParagraph(node);
    case 'heading': {
      const depth = node.attrs?.level;
      if (depth !== 1 && depth !== 2 && depth !== 3) fail('heading-level', 'Only headings of levels 1–3 are supported.');
      return { type: 'heading', depth, children: writeInline(node.content ?? []) };
    }
    case 'bullet_list':
    case 'ordered_list': return writeList(node);
    case 'blockquote': {
      if (!node.content?.length) fail('empty-blockquote', 'Markdown cannot preserve an empty blockquote paragraph.');
      return { type: 'blockquote', children: [{ type: 'paragraph', children: writeInline(node.content) }] };
    }
    case 'code_block': {
      const language = node.attrs?.language;
      if (language !== null && typeof language !== 'string') {
        fail('code-language', 'A fenced code block language must be a string or null.');
      }
      const value = (node.content ?? []).map(child => {
        if (child.type !== 'text' || typeof child.text !== 'string' || child.marks?.length || child.attrs || child.content) {
          fail('code-content', 'A fenced code block can contain only unmarked plain text.');
        }
        return child.text;
      }).join('');
      return { type: 'code', lang: language, value };
    }
    case 'callout': return fail('callout', 'Callout blocks have no supported lossless Markdown or MDX representation.');
    case 'task_list': return {
      type: 'list', ordered: false, spread: false,
      children: node.content!.map(item => ({
        type: 'listItem', checked: item.attrs!.checked as boolean, spread: false, children: [writeParagraph(item.content![0])],
      })),
    };
    case 'visual': {
      const kind = node.attrs?.kind;
      const name = [...names].find(([, candidate]) => candidate === kind)?.[0];
      if (!name) fail('mdx-component', 'Visual blocks require MDX mode and a registered mdxName.');
      return { type: 'mdxJsxFlowElement', name, attributes: [
        { type: 'mdxJsxAttribute', name: 'data', value: encodeURIComponent(JSON.stringify(node.attrs?.props)) },
      ], children: [] };
    }
    default: return fail('unsupported-block', `Cannot serialize block: ${node.type}.`);
  }
}

function serialize(document: BlockDocument, mode: MarkdownOptions['mode'], names: ReadonlyMap<string, string>): string {
  const blocks = document.doc.content ?? [];
  if (blocks.length === 1 && blocks[0]?.type === 'paragraph' && !blocks[0].content?.length) {
    if (!equalNode(document.doc, parse('', mode, names).document.doc)) {
      fail('unrepresentable-content', 'Empty Markdown would lose document content.');
    }
    return '';
  }
  const root: Root = { type: 'root', children: blocks.map(block => writeBlock(block, names)) };
  for (const fence of ['`', '~'] as const) {
    for (const emphasis of ['*', '_'] as const) {
      try {
        const source = toMarkdown(root, { emphasis, bullet: '-', listItemIndent: 'one', fence, fences: true,
          resourceLink: mode === 'mdx', extensions: [gfmTaskListItemToMarkdown(), ...(mode === 'mdx' ? [mdxToMarkdown()] : [])] });
        if (equalNode(document.doc, parse(source, mode, names).document.doc)) return source;
      } catch {
        // A candidate may become invalid or unsupported on reparse. Try the
        // alternate delimiters, but never return a candidate that failed checking.
      }
    }
  }
  return fail('unrepresentable-content', 'Markdown could not preserve this document. Check list boundaries, whitespace, line breaks, inline marks, link destinations and code fences.');
}

export function importMarkdown(source: string, options: MarkdownOptions = {}): Result<BlockDocument> {
  try {
    const names = components(options);
    const parsed = parse(source, options.mode, names);
    const value = checkedDocument(parsed.document, options.registry);
    const diagnostics: MarkdownDiagnostic[] = [];
    if (parsed.empty) diagnostics.push(warning('empty-source', 'No blocks were parsed; imported as one empty paragraph.'));
    try {
      if (serialize(value, options.mode, names) !== source) {
        diagnostics.push(warning('canonicalized-source', 'Original source spelling and layout are not retained; re-export uses canonical Markdown.'));
      }
    } catch (error) {
      diagnostics.push(warning('not-reexportable', `Imported content cannot be re-exported losslessly: ${errorDiagnostic(error).message}`));
    }
    return { ok: true, value, diagnostics };
  } catch (error) {
    return { ok: false, diagnostics: [errorDiagnostic(error)] };
  }
}

export function exportMarkdown(document: BlockDocument, options: MarkdownOptions = {}): Result<string> {
  try {
    const names = components(options);
    const checked = checkedDocument(document, options.registry);
    const value = serialize(checked, options.mode, names);
    return { ok: true, value, diagnostics: value === ''
      ? [warning('empty-paragraph', 'A single empty paragraph exports as empty Markdown and imports back as one empty paragraph.')]
      : [] };
  } catch (error) {
    return { ok: false, diagnostics: [errorDiagnostic(error)] };
  }
}
