import type { BlockDocument, DocumentNode } from '@side-labs/block-editor/document';

const text = (value: string, ...marks: string[]): DocumentNode => ({ type: 'text', text: value, ...(marks.length ? { marks: marks.map(type => ({ type })) } : {}) });
const paragraph = (...content: DocumentNode[]): DocumentNode => ({ type: 'paragraph', content });
const heading = (level: number, value: string): DocumentNode => ({ type: 'heading', attrs: { level }, content: [text(value)] });
const item = (value: string): DocumentNode => ({ type: 'list_item', content: [paragraph(text(value))] });
const document = (content: DocumentNode[]): BlockDocument => ({ version: 1, doc: { type: 'doc', content } });
export const exampleDocument = () => document([
  heading(1, 'Field notes'),
  paragraph(text('A place to put a thought in order. '), text('Edit this text', 'strong'), text(' or move a whole block without cutting and pasting.')),
  { type: 'bullet_list', content: [item('Keep the note short and useful.'), item('Put the evidence next to the claim.')] },
  paragraph(text('The document can be displayed on its own. '), text('Try a read-only snapshot', 'em'), text(' to see it outside the editor.')),
]);

const passages = [
  'The team started with a small observation and wrote down what changed, what stayed the same, and what evidence would make them revise their interpretation at the next review.',
  'A short morning walk made the sequence easier to remember. We paused at the market, compared the previous notes, and kept the details that anchored the story to a place.',
  'Rather than list every result, the draft focuses on the measurements that explain the change. The notes below record the context so a later reader can judge the comparison.',
  'Some patterns only become visible after the same question has been asked across several weeks. We leave room for exceptions and label the observations that still need independent confirmation.',
];
export function longDocument(): BlockDocument {
  const content: DocumentNode[] = [];
  for (let section = 1; section <= 20; section++) {
    content.push(heading(2, `Field report ${section}`));
    for (let p = 0; p < 27; p++) {
      const body = passages[(section + p) % passages.length];
      content.push(paragraph(text(`Observation ${p + 1}: `, 'strong'), text(body), text(' Verify at the next review.', 'em')));
    }
    content.push({ type: 'ordered_list', attrs: { order: 1 }, content: [item('Compare the baseline notes before editing the summary.'), item('Record the next check with its owner and date.')] });
    content.push(paragraph(text(`Review ${section}: `, 'strong'), text('Write a short follow-up once the next check is complete.')));
  }
  return document(content);
}

export const writingDocument = (): BlockDocument => ({ version: 2, doc: { type: 'doc', content: [
  heading(1, 'Writing blocks'),
  paragraph(text('Select this text for quick formatting, or open a block handle to duplicate, delete, move or convert it.')),
  heading(2, 'A few things to try'),
  { type: 'blockquote', content: [text('Make the next step easy to see.')] },
  { type: 'callout', content: [text('Tip: ', 'strong'), text('Open the outline to jump between headings.')] },
  { type: 'task_list', content: [
    { type: 'task_item', attrs: { checked: true }, content: [paragraph(text('Open the writing example'))] },
    { type: 'task_item', attrs: { checked: false }, content: [paragraph(text('Try the Markdown typing shortcuts'))] },
  ] },
  { type: 'code_block', attrs: { language: 'js' }, content: [text('const status = "draft";\n// Displayed as text, never executed.')] },
  paragraph({type: 'text', text: 'Editor documentation', marks: [{ type: 'link', attrs: { href: 'https://prosemirror.net/docs/' } }]}),
] } });


const documentBase = globalThis.document.baseURI;
export const layoutDocument = (): BlockDocument => ({ version: 3, doc: { type: 'doc', content: [
  heading(1, 'Media & layouts'),
  paragraph(text('Switch this image collection between gallery, masonry, slideshow, and carousel. The same images and captions stay in place.')),
  { type: 'visual', attrs: { kind: 'media', props: { layout: 'gallery', items: [
    { src: new URL('assets/demo-dunes.svg', documentBase).pathname, alt: 'Layered dunes under an orange sun', caption: 'Dunes · landscape' },
    { src: new URL('assets/demo-pines.svg', documentBase).pathname, alt: 'Evergreen trees and a crescent moon', caption: 'Pines · portrait' },
    { src: new URL('assets/demo-coast.svg', documentBase).pathname, alt: 'A lighthouse above blue waves', caption: 'Coast · panorama' },
  ] } } },
  { type: 'columns', content: [
    { type: 'column', content: [heading(3, 'First column'), paragraph(text('Write here like any other paragraph.'))] },
    { type: 'column', content: [heading(3, 'Second column'), paragraph(text('Side by side on wide screens; stacked on narrow ones.'))] },
  ] },
  { type: 'toggle', attrs: { open: true }, content: [
    { type: 'toggle_summary', content: [text('More about this example')] },
    { type: 'toggle_body', content: [paragraph(text('Use the arrow to collapse this section. Switching and edits are undoable.'))] },
  ] },
  { type: 'table', content: [
    { type: 'table_row', content: ['Layout', 'Best for'].map(value => ({ type: 'table_header', content: [paragraph(text(value))] })) },
    ...[['Gallery', 'Even thumbnails'], ['Masonry', 'Mixed aspect ratios'], ['Slideshow', 'One image at a time'], ['Carousel', 'Browsing with neighboring images in view']]
      .map(row => ({ type: 'table_row', content: row.map(value => ({ type: 'table_cell', content: [paragraph(text(value))] })) })),
  ] },
] } });

/** Seed the public playground with a small, editable gallery and two writing blocks. */
export function coastalDocument(): BlockDocument {
  const gallery = layoutDocument().doc.content![2]!;
  return { version: 3, doc: { type: 'doc', content: [
    heading(1, 'Coastal field notes'),
    paragraph(text('We left the dunes at dusk and followed the last stretch of trail to the lighthouse.')),
    gallery,
    paragraph(text('Try a different gallery layout, or start a new paragraph with '), text('/', 'code'), text(' to insert a block.')),
  ] } };
}
