import { DOMParser as SchemaParser, Slice } from 'prosemirror-model';
import { validateLinkHref } from './document.js';
import { schema } from './schema.js';

const tags = new Set(['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'pre', 'br', 'div', 'strong', 'em', 'code', 'a']);
const blocked = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'frame', 'object', 'embed', 'img', 'picture', 'audio', 'video', 'canvas', 'svg', 'math', 'input', 'button', 'select', 'textarea', 'link', 'meta', 'title', 'base']);
const unsupported = new Set(['table', 'details']);
const MAX_HTML = 1_000_000;

/** Parse inertly, rebuild only known markup, then hand the clean tree to the editor schema. */
export function readClipboardHTML(html: string, dom: Document): Slice | undefined {
  if (!html || html.length > MAX_HTML) return;
  // A detached <template>'s contents are inert: not even an img/iframe src is loaded.
  const raw = dom.createElement('template');
  raw.innerHTML = html;
  const clean = dom.createElement('div');
  let budget = 12_000;
  let meaningful = false;
  function append(source: Node, into: Node, depth: number, bold = false, italic = false) {
    if (--budget < 0 || depth > 64) throw new RangeError('Clipboard markup exceeds limits');
    if (source.nodeType === 3) {
      const value = source.nodeValue ?? '';
      if (!value) return;
      meaningful ||= /\S/u.test(value);
      let node: Node = dom.createTextNode(value);
      if (italic) { const mark = dom.createElement('em'); mark.append(node); node = mark; }
      if (bold) { const mark = dom.createElement('strong'); mark.append(node); node = mark; }
      into.appendChild(node);
      return;
    }
    if (source.nodeType !== 1) return;
    const el = source as HTMLElement;
    let tag = el.localName;
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || blocked.has(tag)) return;
    if (unsupported.has(tag)) throw new TypeError('Unsupported clipboard structure');
    if (tag === 'b' || tag === 'strong') bold = true;
    if (tag === 'i' || tag === 'em') italic = true;
    const weight = el.style?.fontWeight;
    if (weight === 'normal' || (weight && /^\d+$/.test(weight) && Number(weight) < 600)) bold = false;
    else if (weight === 'bold' || weight === 'bolder' || (weight && /^\d+$/.test(weight) && Number(weight) >= 600)) bold = true;
    if (el.style?.fontStyle === 'normal') italic = false;
    else if (/^(italic|oblique)\b/.test(el.style?.fontStyle ?? '')) italic = true;
    if (/^h[4-6]$/.test(tag)) tag = 'h3';
    const next = tags.has(tag) && tag !== 'strong' && tag !== 'em' ? dom.createElement(tag) : undefined;
    if (next && tag === 'a') {
      try { next.setAttribute('href', validateLinkHref(el.getAttribute('href'))); } catch { /* Keep label only. */ }
    }
    if (next && tag === 'ol') {
      const start = el.getAttribute('start');
      if (start && /^\d{1,9}$/.test(start)) next.setAttribute('start', start);
    }
    if (next) into.appendChild(next);
    const container = next ?? into;
    for (const child of el.childNodes) append(child, container, depth + 1, bold, italic);
  }
  try {
    for (const child of raw.content.childNodes) append(child, clean, 0);
    if (!meaningful) return;
    const parsed = SchemaParser.fromSchema(schema).parseSlice(clean);
    return parsed.size ? parsed : undefined;
  } catch {
    return; // Fall back to the browser's plain-text representation.
  }
}
