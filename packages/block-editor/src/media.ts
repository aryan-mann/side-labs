import { validateLinkHref } from './document.js';
import type { Registry, VisualBlockSpec, VisualInputContext, VisualInspectorContext, VisualRenderContext } from './document.js';

const layouts = ['image', 'gallery', 'masonry', 'slideshow', 'carousel'] as const;
export type MediaLayout = typeof layouts[number];
export type MediaSource = { src: string; assetId?: never } | { assetId: string; src?: never };
export type MediaItem = MediaSource & { alt: string; caption: string };
export type MediaProps = { layout: MediaLayout; items: MediaItem[] };
export type VideoProps = MediaSource & { caption?: string };
export type MediaAssetKind = 'image' | 'video';
export type MediaResolveContext = VisualRenderContext;
export type MediaPickedAsset = { assetId: string; alt?: string };
export type MediaRegistryOptions = {
  /** Set false to accept only stored asset IDs (plus inert empty placeholders). */
  allowURLSources?: boolean;
  /** Resolve a stored ID to a display URL. This URL is never saved in the document. */
  resolveAsset?: (asset: { assetId: string; kind: MediaAssetKind }, context: MediaResolveContext) =>
    string | null | Promise<string | null>;
  /** Invoked only by an author action. The host handles selection, uploads, and consent. */
  pickAsset?: (context: { kind: MediaAssetKind; signal: AbortSignal; dom: Document }) =>
    MediaPickedAsset | null | Promise<MediaPickedAsset | null>;
};
export type BookmarkProps = { url: string; label?: string; description?: string };

const maxItems = 16;
const urlLimit = 2048;
const shortLimit = 512;
const captionLimit = 1024;

type ApplyContext = VisualInputContext;

function exact(input: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw new TypeError(`${label} must be an object.`);
  }
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !keys.includes(key)) throw new TypeError(`${label} has an unknown field.`);
  }
  return input as Record<string, unknown>;
}

function text(input: unknown, max: number, label: string): string {
  if (typeof input !== 'string' || input.length > max) throw new TypeError(`${label} must be text of at most ${max} characters.`);
  return input;
}

function layoutValue(input: unknown): MediaLayout {
  for (const layout of layouts) if (input === layout) return layout;
  throw new TypeError('Choose a valid media layout.');
}

// Inspect the original path, before URL normalizes dot segments. Reject encoded
// separators and nested escapes rather than guessing how a server decodes them.
function safePath(path: string, label: string) {
  if (/%(?:2f|5c|25|0[0-9a-f]|1[0-9a-f]|7f)|%(?![0-9a-f]{2})/i.test(path) ||
      path.replace(/%2e/gi, '.').split('/').some(segment => segment === '..' || segment === '.')) {
    throw new TypeError(`${label} contains an unsafe path.`);
  }
}

function absoluteLink(input: string, label: string, httpsOnly: boolean) {
  const href = validateLinkHref(input);
  const parts = /^(https?):\/\/([^/?#]+)([^?#]*)/i.exec(href);
  if (!parts || /[@%]/.test(parts[2]) || (httpsOnly && parts[1].toLowerCase() !== 'https')) {
    throw new TypeError(`${label} must be an absolute ${httpsOnly ? 'HTTPS' : 'HTTP(S)'} URL without credentials.`);
  }
  safePath(parts[3], label);
  return href;
}

function asset(input: unknown, label: string): string {
  const src = text(input, urlLimit, label);
  if (!src) return '';
  if (/[\s\u0000-\u001f\u007f\\]/.test(src) || src.startsWith('//')) {
    throw new TypeError(`${label} must be an HTTPS URL or a safe root-relative path.`);
  }
  if (src.startsWith('/')) {
    safePath(src.split(/[?#]/, 1)[0], label);
    return src;
  }
  return absoluteLink(src, label, true);
}

function assetId(input: unknown): string {
  const id = text(input, shortLimit, 'Asset ID');
  if (!id.trim() || /[\u0000-\u001f\u007f]/.test(id)) throw new TypeError('Asset ID must be nonblank and contain no control characters.');
  return id;
}

function source(value: Record<string, unknown>, label: string): MediaSource {
  const hasUrl = Object.hasOwn(value, 'src');
  const hasId = Object.hasOwn(value, 'assetId');
  if (hasUrl === hasId) throw new TypeError(`${label} must have exactly one source: src or assetId.`);
  // The legacy empty src (including the default video) remains valid.
  return hasUrl ? { src: asset(value.src, `${label} URL`) } : { assetId: assetId(value.assetId) };
}

function validateMedia(input: unknown, allowURLSources = true): MediaProps {
  const value = exact(input, ['layout', 'items'], 'Media');
  const layout = layoutValue(value.layout);
  if (!Array.isArray(value.items) || value.items.length > maxItems) {
    throw new TypeError(`Media items must be a list of at most ${maxItems} images.`);
  }
  return { layout, items: Array.from(value.items, (entry: unknown, i) => {
    const label = `Image ${i + 1}`;
    const item = exact(entry, ['src', 'assetId', 'alt', 'caption'], label);
    const media = source(item, label);
    if (!allowURLSources && media.src) throw new TypeError(`${label} requires a library asset.`);
    return {
      ...media,
      alt: text(item.alt, shortLimit, `${label} alt text`),
      caption: text(item.caption, captionLimit, `${label} caption`),
    };
  }) };
}

function validateVideo(input: unknown, allowURLSources = true): VideoProps {
  const value = exact(input, ['src', 'assetId', 'caption'], 'Video');
  const media = source(value, 'Video');
  if (!allowURLSources && media.src) throw new TypeError('Video requires a library asset.');
  return {
    ...media,
    ...(Object.hasOwn(value, 'caption') ? { caption: text(value.caption, captionLimit, 'Video caption') } : {}),
  };
}

function validateBookmark(input: unknown): BookmarkProps {
  const value = exact(input, ['url', 'label', 'description'], 'Bookmark');
  const url = text(value.url, urlLimit, 'Bookmark URL');
  return {
    url: url ? absoluteLink(url, 'Bookmark URL', false) : '',
    ...(Object.hasOwn(value, 'label') ? { label: text(value.label, shortLimit, 'Bookmark label') } : {}),
    ...(Object.hasOwn(value, 'description') ? { description: text(value.description, captionLimit, 'Bookmark description') } : {}),
  };
}

function element<K extends keyof HTMLElementTagNameMap>(dom: Document, tag: K, classes?: string, content?: string) {
  const node = dom.createElement(tag);
  if (classes) node.className = classes;
  if (content !== undefined) node.textContent = content;
  return node;
}

function button(dom: Document, label: string, run: () => void) {
  const node = element(dom, 'button', 'ble-media-button', label);
  node.type = 'button';
  node.addEventListener('click', run);
  return node;
}

const placeholder = (dom: Document, label: string) => element(dom, 'div', 'ble-media-placeholder', label);

function httpUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url;
  } catch { /* An inert document may not have a usable URL. */ }
  return undefined;
}

function assetSlot(dom: Document, media: MediaSource, kind: MediaAssetKind, context: MediaResolveContext,
  resolveAsset: MediaRegistryOptions['resolveAsset'], create: (href: string) => HTMLElement) {
  const slot = element(dom, 'div', 'ble-media-asset');
  const { signal } = context;
  const page = httpUrl(dom.URL);
  // Resolve against the actual document URL, not an author's <base href>.
  const toUrl = (src: string) => src.startsWith('/') ? (page ? new URL(src, page) : undefined) : new URL(src);
  if (signal.aborted) {
    slot.append(placeholder(dom, 'Media loading canceled.'));
  } else if (media.assetId !== undefined) {
    if (!resolveAsset) {
      slot.append(placeholder(dom, `Library ${kind} requires an asset resolver.`));
      return slot;
    }
    const status = placeholder(dom, `Loading library ${kind}…`);
    status.setAttribute('role', 'status');
    slot.append(status);
    const abort = () => { status.textContent = 'Media loading canceled.'; };
    const failed = () => {
      signal.removeEventListener('abort', abort);
      if (!signal.aborted) status.textContent = `Could not load library ${kind}.`;
    };
    const resolved = (result: string | null) => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) return;
      try {
        if (typeof result === 'string' && result.startsWith('blob:')) {
          const origin = dom.defaultView?.origin ?? page?.origin;
          const blob = new URL(result);
          if (!origin || origin === 'null' || result.length > urlLimit || /[\s\u0000-\u001f\u007f\\]/.test(result) || blob.origin !== origin) throw new TypeError('Expected a same-origin blob URL.');
          slot.replaceChildren(create(blob.href));
          return;
        }
        const src = result === null ? '' : asset(result, 'Resolved asset URL');
        if (!src) {
          status.textContent = `Library ${kind} unavailable.`;
          return;
        }
        const url = toUrl(src);
        if (!url) status.textContent = 'This relative asset needs a document URL.';
        // The host explicitly opted in to rendering provider URLs without the raw URL gate.
        else slot.replaceChildren(create(url.href));
      } catch { failed(); }
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      const result = resolveAsset({ assetId: media.assetId, kind }, context);
      if (typeof result === 'string' || result === null) resolved(result);
      else void Promise.resolve(result).then(resolved, failed);
    } catch { failed(); }
  } else if (!media.src) {
    slot.append(placeholder(dom, kind === 'image' ? 'No image URL' : 'No video URL'));
  } else {
    const url = toUrl(media.src);
    if (!url) {
      slot.append(placeholder(dom, 'This relative asset needs a document URL.'));
    } else if ((dom.defaultView?.origin ?? page?.origin) === url.origin) {
      slot.append(create(url.href));
    } else {
      const gate = placeholder(dom, `External ${kind} from ${url.host}`);
      const load = button(dom, `Load ${kind}`, () => {
        if (signal.aborted) return;
        const asset = create(url.href);
        const restoreFocus = load.matches(':focus');
        slot.replaceChildren(asset);
        if (restoreFocus) {
          if (kind === 'image') asset.tabIndex = -1;
          asset.focus({ preventScroll: true });
        }
      });
      gate.append(load);
      slot.append(gate);
    }
  }
  return slot;
}

function imageFigure(dom: Document, item: MediaItem, context: MediaResolveContext, resolveAsset: MediaRegistryOptions['resolveAsset']) {
  const figure = element(dom, 'figure', 'ble-media-item');
  figure.append(assetSlot(dom, item, 'image', context, resolveAsset, href => {
    const img = element(dom, 'img');
    img.alt = item.alt;
    img.decoding = 'async';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = href;
    return img;
  }));
  if (item.caption) figure.append(element(dom, 'figcaption', 'ble-media-caption', item.caption));
  return figure;
}

function navigation(dom: Document, root: HTMLElement, track: HTMLElement, slides: HTMLElement[], layout: 'slideshow' | 'carousel') {
  let index = 0;
  const count = slides.length;
  const carousel = layout === 'carousel';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', carousel ? 'Image carousel' : 'Image slideshow');
  track.setAttribute('role', 'group');
  track.setAttribute('aria-label', 'Images. Use arrow keys to navigate.');
  track.tabIndex = 0;

  const controls = element(dom, 'div', 'ble-media-navigation');
  const status = element(dom, 'span', 'ble-media-position');
  status.setAttribute('role', 'status');
  const previous = button(dom, 'Previous', () => go(index - 1));
  const next = button(dom, 'Next', () => go(index + 1));
  previous.setAttribute('aria-label', 'Previous image');
  next.setAttribute('aria-label', 'Next image');
  controls.append(previous, status, next);
  root.append(controls);

  function update() {
    if (!carousel) slides.forEach((slide, i) => { slide.hidden = i !== index; });
    previous.setAttribute('aria-disabled', String(index === 0));
    next.setAttribute('aria-disabled', String(index === count - 1));
    status.textContent = `Image ${index + 1} of ${count}`;
  }

  function center(node: HTMLElement) {
    const box = node.getBoundingClientRect();
    return box.left + box.width / 2;
  }

  function go(target: number) {
    if (target < 0 || target >= count || target === index) return;
    index = target;
    update();
    if (carousel) {
      const delta = center(slides[index]) - center(track);
      if (typeof track.scrollBy === 'function') track.scrollBy({ left: delta, behavior: 'auto' });
      else track.scrollLeft += delta;
    }
  }

  if (carousel) track.addEventListener('scroll', () => {
    const viewport = center(track);
    let nearest = index;
    for (let i = 0; i < count; i++) {
      if (Math.abs(center(slides[i]) - viewport) < Math.abs(center(slides[nearest]) - viewport)) nearest = i;
    }
    if (nearest !== index) { index = nearest; update(); }
  }, { passive: true });

  root.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.shiftKey || event.metaKey ||
        (event.target !== track && event.target !== previous && event.target !== next)) return;
    const rtl = dom.defaultView?.getComputedStyle(track).direction === 'rtl';
    let target: number;
    switch (event.key) {
      case 'ArrowLeft': target = index + (rtl ? 1 : -1); break;
      case 'ArrowRight': target = index + (rtl ? -1 : 1); break;
      case 'Home': target = 0; break;
      case 'End': target = count - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    go(target);
  });
  update();
}

function renderMedia(props: Record<string, unknown>, dom: Document, context: MediaResolveContext,
  resolveAsset: MediaRegistryOptions['resolveAsset']) {
  const { layout, items } = validateMedia(props);
  const root = element(dom, 'div', 'ble-media');
  root.dataset.layout = layout;
  if (!items.length) {
    root.append(placeholder(dom, 'No images yet'));
    return root;
  }
  const track = element(dom, 'div', 'ble-media-track');
  const slides = items.map(item => imageFigure(dom, item, context, resolveAsset));
  track.append(...slides);
  root.append(track);
  if (slides.length > 1 && (layout === 'slideshow' || layout === 'carousel')) navigation(dom, root, track, slides, layout);
  else if (layout === 'carousel') root.dataset.single = '';
  return root;
}

function renderVideo(props: Record<string, unknown>, dom: Document, context: MediaResolveContext,
  resolveAsset: MediaRegistryOptions['resolveAsset']) {
  const media = validateVideo(props);
  const root = element(dom, 'figure', 'ble-media ble-media-video');
  root.append(assetSlot(dom, media, 'video', context, resolveAsset, href => {
    const video = element(dom, 'video');
    video.controls = true;
    video.preload = 'none';
    video.playsInline = true;
    video.src = href;
    return video;
  }));
  if (media.caption) root.append(element(dom, 'figcaption', 'ble-media-caption', media.caption));
  return root;
}

function renderBookmark(props: Record<string, unknown>, dom: Document) {
  const { url, label, description } = validateBookmark(props);
  const root = element(dom, 'div', 'ble-media ble-media-bookmark');
  if (url) {
    const link = element(dom, 'a', 'ble-media-bookmark-link', label || url);
    link.href = url;
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    root.append(link);
  } else root.append(placeholder(dom, label || 'No bookmark URL'));
  if (description) root.append(element(dom, 'div', 'ble-media-caption', description));
  return root;
}

function layoutSelect(dom: Document, initial: MediaLayout) {
  const label = element(dom, 'label', 'ble-media-field', 'Layout');
  const select = element(dom, 'select');
  select.setAttribute('aria-label', 'Media layout');
  for (const layout of layouts) {
    const option = element(dom, 'option', undefined, layout[0].toUpperCase() + layout.slice(1));
    option.value = layout;
    select.append(option);
  }
  select.value = initial;
  label.append(select);
  return { label, select };
}

function field(dom: Document, name: string, initial: string | undefined, limit: number, isUrl = false, rows = 1) {
  const label = element(dom, 'label', 'ble-media-field', name);
  const input = isUrl ? element(dom, 'input') : element(dom, 'textarea');
  if (input.tagName === 'INPUT') input.inputMode = 'url';
  else (input as HTMLTextAreaElement).rows = rows;
  input.maxLength = limit;
  input.value = initial ?? '';
  const displayed = input.value;
  label.append(input);
  // Textareas normalize CRLF; leave untouched fields byte-for-byte unchanged.
  return { label, input, read: () => input.value === displayed ? initial : input.value };
}

function errorText(dom: Document) {
  const error = element(dom, 'div', 'ble-media-error ble-control-error');
  error.setAttribute('role', 'alert');
  return error;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Could not apply settings.';
}

function finishForm(form: HTMLFormElement, { dom, apply, signal }: ApplyContext, initial: unknown,
  read: () => unknown, validate: (draft: unknown) => unknown, isPending = () => false, footer?: HTMLElement) {
  const error = errorText(dom);
  const actions = footer ?? element(dom, 'div', 'ble-media-field-actions');
  actions.classList.add('ble-media-footer');
  const save = element(dom, 'button', 'ble-media-button ble-media-save', 'Save');
  save.type = 'submit';
  actions.append(save);
  form.append(actions, error);
  let saved = JSON.stringify(initial);
  const canSave = (draft: unknown) => !signal.aborted && !isPending() && JSON.stringify(draft) !== saved;
  function refresh() {
    save.disabled = !canSave(read());
    error.textContent = '';
  }
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const draft = read();
    if (!canSave(draft)) return;
    try {
      apply(validate(draft));
      saved = JSON.stringify(draft);
      if (!signal.aborted) refresh();
    } catch (caught) { error.textContent = message(caught); }
  });
  return refresh;
}

function sourceField(dom: Document, kind: MediaAssetKind, initial: MediaSource, onChange: () => void, allowURLSources: boolean) {
  const url = field(dom, kind === 'image' ? 'Image URL' : 'Video URL', initial.src, urlLimit, true);
  const library = element(dom, 'div', 'ble-media-field-actions ble-media-library-source');
  let id = initial.assetId;
  let revision = 0;
  const useUrl = button(dom, 'Use a URL', () => {
    id = undefined;
    revision++;
    update();
    url.input.focus();
    onChange();
  });
  url.input.addEventListener('input', () => { revision++; });
  library.append(element(dom, 'span'), useUrl);
  function update() {
    url.label.hidden = url.input.disabled = !allowURLSources || id !== undefined;
    library.hidden = allowURLSources && id === undefined;
    useUrl.hidden = useUrl.disabled = !allowURLSources || id === undefined;
    library.firstElementChild!.textContent = id === undefined ? `No library ${kind} selected` : `Library ${kind}`;
  }
  update();
  return {
    nodes: [url.label, library], url: url.input, useUrl,
    version: () => revision,
    focus: () => (!allowURLSources ? null : id === undefined ? url.input : useUrl)?.focus(),
    read: (): MediaSource => id === undefined ? { src: url.read() ?? '' } : { assetId: id },
    setAsset: (assetId: string) => {
      id = assetId;
      revision++;
      url.input.value = '';
      update();
    },
  };
}

function libraryPicker({ dom, signal, holdOpen }: VisualInspectorContext, kind: MediaAssetKind, pickAsset: MediaRegistryOptions['pickAsset'],
  picked: (asset: MediaPickedAsset, trigger: HTMLButtonElement) => void, onChange: () => void, version = () => 0) {
  if (!pickAsset) return undefined;
  const pick = pickAsset;
  let pending = false;
  let blocked = false;
  const status = element(dom, 'div', 'ble-media-feedback');
  status.setAttribute('role', 'status');
  const trigger = button(dom, 'Add from library', () => { void open(); });
  function update() { trigger.setAttribute('aria-disabled', String(blocked || pending || signal.aborted)); }
  async function open() {
    if (signal.aborted || pending || blocked) return;
    const started = version();
    pending = true;
    status.textContent = 'Waiting for the library…';
    update();
    onChange();
    const release = holdOpen();
    try {
      const result = await pick({ kind, signal, dom });
      if (signal.aborted || started !== version() || result === null) return;
      const id = assetId(result.assetId);
      const alt = result.alt === undefined ? undefined : text(result.alt, shortLimit, 'Alt text');
      picked({ assetId: id, ...(alt === undefined ? {} : { alt }) }, trigger);
    } catch {
      if (!signal.aborted && started === version()) status.textContent = 'Could not select an asset from the library.';
    } finally {
      release();
      pending = false;
      if (!signal.aborted) {
        if (status.textContent === 'Waiting for the library…') status.textContent = '';
        update();
        onChange();
      }
    }
  }
  update();
  return { trigger, status, pending: () => pending, setBlocked: (value: boolean) => { blocked = value; update(); } };
}

type InspectorRow = {
  group: HTMLFieldSetElement;
  legend: HTMLLegendElement;
  source: ReturnType<typeof sourceField>;
  alt: ReturnType<typeof field>;
  caption: ReturnType<typeof field>;
  up: HTMLButtonElement;
  down: HTMLButtonElement;
  allowEmpty: boolean;
};

function inspectMedia(props: Record<string, unknown>, context: VisualInspectorContext, pickAsset: MediaRegistryOptions['pickAsset'], allowURLSources: boolean) {
  const initial = validateMedia(props);
  const { dom, signal } = context;
  const form = element(dom, 'form', 'ble-media-inspector');
  const empty = element(dom, 'p', 'ble-media-empty', !allowURLSources
    ? (pickAsset ? 'No images yet. Choose an image from your library.' : 'No images yet. A host library picker is required.')
    : (pickAsset ? 'No images yet. Add an image by URL or from your library.' : 'No images yet. Add an image by URL.'));
  const list = element(dom, 'div', 'ble-media-fields');
  const actions = element(dom, 'div', 'ble-media-field-actions');
  const rows: InspectorRow[] = [];
  const add = button(dom, 'Add image', () => {
    if (signal.aborted || add.disabled) return;
    const entry = addRow({ src: '', alt: '', caption: '' });
    sync();
    entry.source.focus();
  });
  const library = libraryPicker(context, 'image', pickAsset, ({ assetId, alt }, trigger) => {
    const entry = addRow({ assetId, alt: alt ?? '', caption: '' });
    sync();
    if (trigger.matches(':focus')) entry.alt.input.focus();
  }, sync);
  if (allowURLSources) actions.append(add);
  if (library) actions.append(library.trigger);
  form.append(empty, list);
  if (library) form.append(library.status);

  const refresh = finishForm(form, context, initial, () => ({
    layout: initial.layout,
    items: rows.map(({ source, alt, caption }) => ({ ...source.read(), alt: alt.read(), caption: caption.read() })),
  }), draft => {
    const media = validateMedia(draft, allowURLSources);
    const missing = media.items.findIndex((item, i) => item.src === '' && !rows[i].allowEmpty);
    if (missing !== -1) throw new TypeError(`Enter a URL for image ${missing + 1}, or remove it.`);
    return media;
  }, library?.pending, actions);

  function sync() {
    rows.forEach((entry, i) => {
      entry.legend.textContent = `Image ${i + 1}`;
      entry.up.disabled = i === 0;
      entry.down.disabled = i === rows.length - 1;
    });
    empty.hidden = rows.length !== 0;
    list.hidden = rows.length === 0;
    add.disabled = rows.length + Number(library?.pending() ?? false) >= maxItems;
    library?.setBlocked(rows.length >= maxItems);
    refresh();
  }

  function addRow(item: MediaItem, allowEmpty = false): InspectorRow {
    const group = element(dom, 'fieldset', 'ble-media-item-fields');
    const legend = element(dom, 'legend');
    const source = sourceField(dom, 'image', item, sync, allowURLSources);
    const alt = field(dom, 'Alt text', item.alt, shortLimit);
    const caption = field(dom, 'Caption', item.caption, captionLimit, false, 2);
    const actions = element(dom, 'div', 'ble-media-field-actions');
    const up = button(dom, 'Move up', () => move(-1));
    const down = button(dom, 'Move down', () => move(1));
    const remove = button(dom, 'Remove image', () => {
      const i = rows.indexOf(entry);
      rows.splice(i, 1);
      group.remove();
      sync();
      const neighbor = rows[i] ?? rows[i - 1];
      if (neighbor) neighbor.source.focus();
      else (library?.trigger ?? add).focus();
    });
    const entry = { group, legend, source, alt, caption, up, down, allowEmpty };
    function move(delta: -1 | 1) {
      const i = rows.indexOf(entry);
      const other = rows[i + delta];
      if (!other) return;
      [rows[i], rows[i + delta]] = [other, entry];
      if (delta < 0) list.insertBefore(group, other.group);
      else list.insertBefore(other.group, group);
      sync();
      const action = delta < 0 ? up : down;
      if (action.disabled) source.focus();
      else action.focus();
    }
    actions.append(up, down, remove);
    group.append(legend, ...source.nodes, alt.label, caption.label, actions);
    rows.push(entry);
    list.append(group);
    return entry;
  }

  initial.items.forEach(item => addRow(item, item.src === ''));
  sync();
  return form;
}

function inspectVideo(props: Record<string, unknown>, context: VisualInspectorContext, pickAsset: MediaRegistryOptions['pickAsset'], allowURLSources: boolean) {
  const video = validateVideo(props);
  const { dom } = context;
  const form = element(dom, 'form', 'ble-media-inspector');
  const source = sourceField(dom, 'video', video, () => refresh(), allowURLSources);
  const caption = field(dom, 'Caption', video.caption, captionLimit, false, 2);
  const library = libraryPicker(context, 'video', pickAsset, ({ assetId }) => {
    const focusSource = source.url.matches(':focus');
    source.setAsset(assetId);
    if (focusSource) source.useUrl.focus();
  }, () => refresh(), source.version);
  form.append(...source.nodes, caption.label);
  if (library) {
    const actions = element(dom, 'div', 'ble-media-field-actions');
    actions.append(library.trigger);
    form.append(actions, library.status);
  }
  const refresh = finishForm(form, context, video, () => {
    const value = caption.read();
    return { ...source.read(), ...(value !== undefined ? { caption: value } : {}) };
  }, draft => validateVideo(draft, allowURLSources), library?.pending);
  refresh();
  return form;
}

function inspectBookmark(props: Record<string, unknown>, context: ApplyContext) {
  const bookmark = validateBookmark(props);
  const { dom } = context;
  const form = element(dom, 'form', 'ble-media-inspector');
  const url = field(dom, 'Bookmark URL', bookmark.url, urlLimit, true);
  const label = field(dom, 'Label', bookmark.label, shortLimit);
  const description = field(dom, 'Description', bookmark.description, captionLimit, false, 2);
  form.append(url.label, label.label, description.label);
  const refresh = finishForm(form, context, bookmark, () => {
    const name = label.read(), detail = description.read();
    return { url: url.read(), ...(name !== undefined ? { label: name } : {}),
      ...(detail !== undefined ? { description: detail } : {}) };
  }, validateBookmark);
  refresh();
  return form;
}

function quickEdit(props: Record<string, unknown>, { dom, apply, signal }: ApplyContext) {
  const { layout, items } = validateMedia(props);
  let current = layout;
  const root = element(dom, 'div', 'ble-media-quick-edit');
  const { label, select } = layoutSelect(dom, current);
  const error = errorText(dom);
  root.append(label, error);
  select.addEventListener('change', () => {
    if (signal.aborted) return;
    error.textContent = '';
    try {
      const chosen = layoutValue(select.value);
      if (chosen === current) return;
      apply({ layout: chosen, items });
      current = chosen;
    } catch (caught) {
      select.value = current;
      error.textContent = message(caught);
    }
  });
  return root;
}

/** Opt-in visual blocks for the editor, standalone renderer, and MDX interchange. */
export function createMediaRegistry({ resolveAsset, pickAsset, allowURLSources = true }: MediaRegistryOptions = {}): Registry {
  const media: VisualBlockSpec = {
    label: 'Media', mdxName: 'Media', defaults: { layout: 'image', items: [] },
    editLabel: 'Manage images', inspectTitle: 'Manage images',
    validate: props => validateMedia(props, allowURLSources),
    render: (props, dom, context) => renderMedia(props, dom, context, resolveAsset),
    inspect: (props, context) => inspectMedia(props, context, pickAsset, allowURLSources),
    quickEdit,
  };
  const video: VisualBlockSpec = {
    label: 'Video', mdxName: 'Video', defaults: { src: '' },
    validate: props => validateVideo(props, allowURLSources),
    render: (props, dom, context) => renderVideo(props, dom, context, resolveAsset),
    inspect: (props, context) => inspectVideo(props, context, pickAsset, allowURLSources),
  };
  const bookmark: VisualBlockSpec = {
    label: 'Bookmark', mdxName: 'Bookmark', defaults: { url: '' },
    validate: validateBookmark, render: renderBookmark, inspect: inspectBookmark,
  };
  return Object.freeze({ media, video, bookmark });
}

export const mediaRegistry = createMediaRegistry();
