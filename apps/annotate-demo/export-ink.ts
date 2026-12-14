import { PDFDocument, PDFHexString, PDFName, type PDFRef } from 'pdf-lib';
import { inkOutline, type InkMark } from '@side-labs/annotate/ink';

// Write a copy, keeping the source PDF and any existing layer configuration intact.
export async function downloadInk(source: File | string, marks: InkMark[]) {
  const input = typeof source === 'string' ? await fetch(source) : source;
  const pdf = await PDFDocument.load(await input.arrayBuffer());
  const { context } = pdf;
  const pages = pdf.getPages();
  const layers = new Map<string, PDFRef>();
  const createLayers = !pdf.catalog.has(PDFName.of('OCProperties'));
  const text = PDFHexString.fromText;
  for (const { id, anchor, layerId } of marks) {
    const page = pages[anchor.page-1];
    if (!page) throw new Error('Missing page');
    if (createLayers && !layers.has(layerId)) {
      layers.set(layerId, context.register(context.obj({ Type: 'OCG', Name: text(layerId) })));
    }
    const outline = inkOutline(anchor);
    const color = [1,3,5].map(i => parseInt(anchor.color.slice(i,i+2),16)/255);
    const rect = [Infinity,Infinity,-Infinity,-Infinity];
    const operators = ['/Pen gs', color.map(c => c.toFixed(5)).join(' ') + ' rg'];
    for (const [x,y] of outline) {
      rect[0] = Math.min(rect[0],x-1);
      rect[1] = Math.min(rect[1],y-1);
      rect[2] = Math.max(rect[2],x+1);
      rect[3] = Math.max(rect[3],y+1);
      operators.push(x.toFixed(3) + ' ' + y.toFixed(3) + (operators.length === 2 ? ' m' : ' l'));
    }
    operators.push('h f');
    const alpha = anchor.brush === 'marker' ? .38 : 1;
    const appearance = context.register(context.flateStream(operators.join('\n'), {
      Type: 'XObject', Subtype: 'Form', BBox: rect,
      Resources: { ExtGState: { Pen: { Type: 'ExtGState', ca: alpha, BM: 'Multiply' } } },
    }));
    const points = anchor.points.flatMap(([x,y]) => [x,y]);
    if (points.length === 2) points.push(...points);
    const annotation = context.obj({
      Type: 'Annot', Subtype: 'Ink', NM: text(id), T: text(layerId), Rect: rect, F: 4,
      InkList: [points], C: color, BS: { W: anchor.size, S: 'S' },
      AP: { N: appearance }, OC: layers.get(layerId),
    });
    page.node.addAnnot(context.register(annotation));
  }
  if (layers.size) {
    const refs = [...layers.values()];
    pdf.catalog.set(PDFName.of('OCProperties'), context.obj({
      OCGs: refs, D: { Name: text('Handwriting'), BaseState: 'ON', Order: refs, ON: refs },
    }));
  }
  // Standard ink paths don't carry pressure or time. Preserve these for other tools.
  const data = new TextEncoder().encode(JSON.stringify({ version: 1, strokes: marks }));
  await pdf.attach(data, 'annotate-ink.json', { mimeType: 'application/json' });
  const bytes = await pdf.save();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], {type:'application/pdf'}));
  link.download = 'handwriting.pdf';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
