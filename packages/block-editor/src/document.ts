/** Portable versioned JSON and a DOM renderer. This module has no editor dependencies. */
export type DocumentNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocumentNode[];
  marks?: DocumentMark[];
  text?: string;
};
export type DocumentMark = { type: string; attrs?: Record<string, unknown> };
export type BlockDocument = { version: 1 | 2 | 3; doc: DocumentNode };
export type VisualRenderContext = { mode: 'editor' | 'reader'; signal: AbortSignal };
export type VisualInputContext = { dom: Document; signal: AbortSignal; apply: (props: unknown) => void };
export type VisualInspectorContext = VisualInputContext & {
  close: () => void;
  /** Suspend outside-click dismissal while a host picker/dialog is active. Always release in finally. */
  holdOpen: () => () => void;
};
export type VisualBlockSpec = {
  label: string;
  mdxName?: string;
  defaults: Record<string, unknown>;
  /** Host-owned code. Throw on bad input and return normalized JSON props. */
  validate: (props: unknown) => Record<string, unknown>;
  /** Host-owned code. Use textContent and explicitly allowlist any URL-like props. */
  render: (props: Record<string, unknown>, dom: Document, context: VisualRenderContext) => HTMLElement;
  editLabel?: string;
  inspectTitle?: string;
  /** Optional authoring controls. The standalone renderer never calls this. */
  inspect?: (props: Record<string, unknown>, context: VisualInspectorContext) => HTMLElement;
  /** Optional inline controls, rendered only in an editor. Apply validates and records an undoable edit. */
  quickEdit?: (props: Record<string, unknown>, context: VisualInputContext) => HTMLElement;
};
export type Registry = Readonly<Record<string, VisualBlockSpec>>;

function fail(path: string, reason: string): never { throw new TypeError(`${path}: ${reason}`); }
function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    fail(path, 'expected an object');
  }
  return value as Record<string, unknown>;
}
function object(value: unknown, allowed: readonly string[], path: string) {
  const result = record(value, path);
  for (const key of Object.keys(result)) if (!allowed.includes(key)) fail(path, `unknown field ${key}`);
  return result;
}
function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, 'expected an array');
  return value;
}
const MARKS = ['link', 'strong', 'em', 'code'];
const INLINES = ['text', 'hard_break'];
const TOP = ['paragraph', 'heading', 'bullet_list', 'ordered_list', 'visual'];
const TOP_V2 = [...TOP, 'blockquote', 'callout', 'code_block', 'task_list'];
const STRUCTURES = ['table', 'toggle', 'columns'];
const TOP_V3 = [...TOP_V2, ...STRUCTURES];
const LISTS = ['bullet_list', 'ordered_list'];
export function documentVersion(doc: DocumentNode): 2 | 3 {
  return doc.content?.some(child => STRUCTURES.includes(child.type)) ? 3 : 2;
}

/** Only absolute HTTP(S) links. Portable readers never evaluate href as code. */
export function validateLinkHref(href: unknown): string {
  if (typeof href !== 'string' || href.length > 2048 || !/^https?:\/\//i.test(href) || /[\s\u0000-\u001f\u007f\\]/.test(href)) {
    fail('link.href', 'enter an absolute http:// or https:// URL');
  }
  let url: URL;
  try { url = new URL(href); } catch { return fail('link.href', 'invalid URL'); }
  if (!url.hostname || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    fail('link.href', 'invalid URL or embedded credentials');
  }
  return href;
}

export function emptyDocument(): BlockDocument {
  return { version: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] } };
}
export function getVisualSpec(registry: Registry, kind: string): VisualBlockSpec | undefined {
  return Object.hasOwn(registry, kind) ? registry[kind] : undefined;
}
function jsonProps(value: unknown, path: string): Record<string, unknown> {
  let budget = 4_096;
  let chars = 65_536;
  function copy(v: unknown, depth: number): unknown {
    if (--budget < 0 || depth > 24 || chars < 0) fail(path, 'visual props are too large or deeply nested');
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return Object.is(v, -0) ? 0 : v;
    if (typeof v === 'string') { chars -= v.length; if (chars < 0) fail(path, 'visual props are too large'); return v; }
    if (Array.isArray(v)) return Array.from(v, item => copy(item, depth + 1));
    return Object.fromEntries(Object.entries(record(v, path)).map(([key, val]) => {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) fail(path, 'disallowed prop key');
      chars -= key.length;
      return [key, copy(val, depth + 1)];
    }));
  }
  return copy(record(value, path), 0) as Record<string, unknown>;
}
export function validateVisualProps(spec: VisualBlockSpec, props: unknown, path = 'visual.props') {
  return jsonProps(spec.validate(jsonProps(props, path)), path);
}

/** Parse untrusted JSON data after JSON.parse; no coercion of schema fields or execution. */
export function validateDocument(input: unknown, registry: Registry = {}): BlockDocument {
  const envelope = object(input, ['version', 'doc'], '$');
  const { version } = envelope;
  if (version !== 1 && version !== 2 && version !== 3) fail('$.version', 'expected version 1, 2, or 3');
  let budget = 100_000;
  let textBudget = 5_000_000;
  function node(value: unknown, allowed: readonly string[], path: string, depth: number): DocumentNode {
    if (--budget < 0 || depth > 64) fail(path, 'document exceeds size or nesting limit');
    const n = record(value, path);
    const type = n.type;
    if (typeof type !== 'string' || !allowed.includes(type)) fail(path, `unsupported node type ${String(type)}`);
    const child = (types: readonly string[], min = 0) => {
      const items = n.content === undefined ? [] : array(n.content, `${path}.content`);
      if (items.length < min) fail(path, `expected at least ${min} child node(s)`);
      const result: DocumentNode[] = [];
      for (let i = 0; i < items.length; i++) {
        const next = node(items[i], types, `${path}.content[${i}]`, depth + 1);
        const prev = result.at(-1);
        if (prev?.type === 'text' && next.type === 'text' && JSON.stringify(prev.marks) === JSON.stringify(next.marks)) {
          prev.text += next.text!;
        } else result.push(next);
      }
      return result.length ? { content: result } : {};
    };
    switch (type) {
      case 'doc':
        object(n, ['type', 'content'], path);
        return { type, ...child(version === 1 ? TOP : version === 2 ? TOP_V2 : TOP_V3, 1) };
      case 'paragraph':
      case 'blockquote':
      case 'callout':
        object(n, ['type', 'content'], path);
        return { type, ...child(INLINES) };
      case 'table': {
        object(n, ['type', 'content'], path);
        const rows = child(['table_row'], 1).content!;
        const width = rows[0].content!.length;
        if (rows.length > 100 || width > 20 || rows.some((row, i) => row.content!.length !== width || row.content!.some(cell => cell.type !== (i ? 'table_cell' : 'table_header')))) {
          fail(path, 'expected a rectangular table (up to 100 rows and 20 columns) with a header row');
        }
        return { type, content: rows };
      }
      case 'table_row':
        object(n, ['type', 'content'], path);
        return { type, ...child(['table_header', 'table_cell'], 1) };
      case 'table_header':
      case 'table_cell': {
        object(n, ['type', 'content'], path);
        const content = child(['paragraph'], 1).content!;
        if (content.length !== 1) fail(path, 'a table cell requires one paragraph');
        return { type, content };
      }
      case 'toggle': {
        object(n, ['type', 'attrs', 'content'], path);
        const { open } = object(n.attrs, ['open'], `${path}.attrs`);
        const content = child(['toggle_summary', 'toggle_body'], 2).content!;
        if (typeof open !== 'boolean' || content.length !== 2 || content[0].type !== 'toggle_summary' || content[1].type !== 'toggle_body') fail(path, 'expected an open flag, summary and body');
        return { type, attrs: { open }, content };
      }
      case 'toggle_summary':
        object(n, ['type', 'content'], path);
        return { type, ...child(INLINES) };
      case 'toggle_body':
      case 'column':
        object(n, ['type', 'content'], path);
        return { type, ...child(TOP_V2, 1) };
      case 'columns': {
        object(n, ['type', 'content'], path);
        const content = child(['column'], 2).content!;
        if (content.length > 3) fail(path, 'expected two or three columns');
        return { type, content };
      }
      case 'heading': {
        object(n, ['type', 'attrs', 'content'], path);
        const { level } = object(n.attrs, ['level'], `${path}.attrs`);
        if (level !== 1 && level !== 2 && level !== 3) fail(path, 'heading level must be 1, 2, or 3');
        return { type, attrs: { level }, ...child(INLINES) };
      }
      case 'bullet_list':
        object(n, ['type', 'content'], path);
        return { type, ...child(['list_item'], 1) };
      case 'ordered_list': {
        object(n, ['type', 'attrs', 'content'], path);
        const { order } = object(n.attrs, ['order'], `${path}.attrs`);
        if (typeof order !== 'number' || !Number.isSafeInteger(order) || order < 0 || order > 999_999_999) {
          fail(path, 'ordered list start must be an integer from 0 to 999999999');
        }
        return { type, attrs: { order }, ...child(['list_item'], 1) };
      }
      case 'list_item': {
        object(n, ['type', 'content'], path);
        const result = child(['paragraph', ...LISTS], 1);
        if (result.content?.[0].type !== 'paragraph') fail(path, 'list items must start with a paragraph');
        return { type, ...result };
      }
      case 'task_list':
        object(n, ['type', 'content'], path);
        return { type, ...child(['task_item'], 1) };
      case 'task_item': {
        object(n, ['type', 'attrs', 'content'], path);
        const { checked } = object(n.attrs, ['checked'], `${path}.attrs`);
        if (typeof checked !== 'boolean') fail(path, 'task checked must be a boolean');
        const result = child(['paragraph'], 1);
        if (result.content?.length !== 1) fail(path, 'task items must contain exactly one paragraph');
        return { type, attrs: { checked }, ...result };
      }
      case 'code_block': {
        object(n, ['type', 'attrs', 'content'], path);
        const { language } = object(n.attrs, ['language'], `${path}.attrs`);
        if (language !== null && (typeof language !== 'string' || !/^[A-Za-z0-9_+-]{1,32}$/.test(language))) fail(path, 'invalid code language');
        const result = child(['text']);
        if (result.content?.some(t => t.marks)) fail(path, 'code blocks contain plain text only');
        return { type, attrs: { language }, ...result };
      }
      case 'visual': {
        object(n, ['type', 'attrs'], path);
        const { kind, props } = object(n.attrs, ['kind', 'props'], `${path}.attrs`);
        if (typeof kind !== 'string' || !getVisualSpec(registry, kind)) fail(path, 'visual kind is not registered');
        return { type, attrs: { kind, props: validateVisualProps(getVisualSpec(registry, kind)!, props, `${path}.attrs.props`) } };
      }
      case 'hard_break':
        object(n, ['type'], path);
        return { type };
      case 'text': {
        object(n, ['type', 'text', 'marks'], path);
        if (typeof n.text !== 'string' || !n.text.length) fail(path, 'expected nonempty text');
        if ((textBudget -= n.text.length) < 0) fail(path, 'document exceeds text limit');
        const values = n.marks === undefined ? [] : array(n.marks, `${path}.marks`);
        if (values.length > MARKS.length) fail(path, 'too many marks');
        const byType = new Map<string, DocumentMark>();
        for (const mark of values) {
          const { type: t, attrs } = object(mark, ['type', 'attrs'], `${path}.marks`);
          if (typeof t !== 'string' || !MARKS.includes(t) || byType.has(t) || (version === 1 && t === 'link')) fail(path, 'unknown or repeated mark');
          if (t === 'link') byType.set(t, { type: t, attrs: { href: validateLinkHref(object(attrs, ['href'], `${path}.marks.attrs`).href) } });
          else {
            if (attrs !== undefined) fail(path, 'unexpected mark attributes');
            byType.set(t, { type: t });
          }
        }
        if (byType.has('code') && (byType.has('strong') || byType.has('em'))) fail(path, 'code cannot be combined with bold or italic');
        const marks = MARKS.filter(t => byType.has(t)).map(t => byType.get(t)!);
        return { type, text: n.text, ...(marks.length ? { marks } : {}) };
      }
      default: return fail(path, 'unsupported node');
    }
  }
  return { version, doc: node(envelope.doc, ['doc'], '$.doc', 0) };
}

/** Render to an unattached DOM node. The caller decides where to mount it. */
export type RenderOptions = { registry?: Registry; dom?: Document; signal?: AbortSignal };
export function renderDocument(input: unknown, { registry = {}, dom = globalThis.document, signal = new AbortController().signal }: RenderOptions = {}): HTMLElement {
  const { doc } = validateDocument(input, registry);
  const tags: Record<string, string> = { doc: 'div', paragraph: 'p', bullet_list: 'ul', ordered_list: 'ol', list_item: 'li', task_list: 'ul', task_item: 'li', blockquote: 'blockquote', callout: 'aside', toggle: 'details', toggle_summary: 'summary', toggle_body: 'div', columns: 'div', column: 'div', table_row: 'tr', table_header: 'th', table_cell: 'td', code_block: 'pre', link: 'a', hard_break: 'br', strong: 'strong', em: 'em', code: 'code' };
  function render(n: DocumentNode): Node {
    if (n.type === 'text') {
      let child: Node = dom.createTextNode(n.text!);
      for (const mark of [...(n.marks ?? [])].reverse()) {
        const inline = dom.createElement(tags[mark.type]);
        if (mark.type === 'link') {
          inline.setAttribute('href', mark.attrs!.href as string);
          inline.setAttribute('rel', 'noopener noreferrer');
        }
        inline.append(child);
        child = inline;
      }
      return child;
    }
    if (n.type === 'table') {
      const wrap = dom.createElement('div'); wrap.className = 'ble-table';
      const table = dom.createElement('table'); const body = table.createTBody();
      for (const row of n.content!) body.append(render(row));
      wrap.append(table); return wrap;
    }
    if (n.type === 'visual') {
      const { kind, props } = n.attrs!;
      const block = dom.createElement('div');
      block.className = 'ble-visual';
      block.append(getVisualSpec(registry, kind as string)!.render(props as Record<string, unknown>, dom, { mode: 'reader', signal }));
      return block;
    }
    const el = dom.createElement(n.type === 'heading' ? `h${n.attrs!.level}` : tags[n.type]);
    if (n.type === 'ordered_list' && n.attrs!.order !== 1) el.setAttribute('start', String(n.attrs!.order));
    if (n.type === 'table_header') el.setAttribute('scope', 'col');
    if (n.type === 'toggle') (el as HTMLDetailsElement).open = n.attrs!.open as boolean;
    if (n.type === 'columns') el.dataset.count = String(n.content!.length);
    if (['toggle', 'toggle_summary', 'toggle_body', 'columns', 'column'].includes(n.type)) el.className = `ble-${n.type.replace('_', '-')}`;
    if (n.type === 'callout') el.className = 'ble-callout';
    if (n.type === 'task_list') el.className = 'ble-tasks';
    if (n.type === 'task_item') {
      const control = dom.createElement('input');
      control.type = 'checkbox'; control.disabled = true; control.checked = n.attrs!.checked === true;
      control.setAttribute('aria-label', control.checked ? 'Completed task' : 'Incomplete task');
      el.append(control);
    }
    if (n.type === 'code_block') {
      const code = dom.createElement('code');
      if (n.attrs!.language) code.setAttribute('data-language', n.attrs!.language as string);
      for (const c of n.content ?? []) code.append(render(c));
      el.append(code);
      return el;
    }
    for (const c of n.content ?? []) el.append(render(c));
    return el;
  }
  const root = render(doc) as HTMLElement;
  root.className = 'ble-readonly';
  return root;
}

/** Reader lifecycle for host components/providers. Mount element, then call destroy before unmounting. */
export function mountDocument(input: unknown, options: Omit<RenderOptions, 'signal'> = {}) {
  const controller = new AbortController();
  try {
    const element = renderDocument(input, { ...options, signal: controller.signal });
    return { element, destroy() { controller.abort(); element.remove(); } };
  } catch (error) { controller.abort(); throw error; }
}
