import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PdfSection } from './model.js';

type Bookmark = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number];
const clamp = (n: number) => Math.max(0, Math.min(1, n));

async function bookmark(pdf: PDFDocumentProxy, item: Bookmark, depth: number): Promise<PdfSection | undefined> {
  const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
  if (!dest || !item.title.trim() || item.url) return;
  const [ref, kind, x, y] = dest;
  const index = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref);
  if (!Number.isInteger(index) || index < 0 || index >= pdf.numPages) return;
  const at = kind?.name === 'XYZ' ? y : ['FitH', 'FitBH'].includes(kind?.name) ? x : null;
  let top = 0;
  if (Number.isFinite(at)) {
    const view = (await pdf.getPage(index + 1)).getViewport({ scale: 1 });
    if (view.rotation === 0) top = clamp(view.convertToViewportPoint(0, at)[1] / view.height);
  }
  return { title: item.title.trim(), page: index + 1, top, depth, source: 'bookmark' };
}

async function headings(page: PDFPageProxy): Promise<PdfSection[]> {
  const view = page.getViewport({ scale: 1 });
  if (view.rotation !== 0) return [];
  const lines: { y: number; size: number; font: string; text: string }[] = [];
  for (const item of (await page.getTextContent()).items) {
    if (!('str' in item) || !item.str || item.transform[0] <= 0 || item.transform[1] !== 0) continue;
    const y = item.transform[5];
    const last = lines.at(-1);
    if (last && Math.abs(last.y - y) < 1) last.text += item.str;
    else lines.push({ y, size: item.height, font: item.fontName, text: item.str });
  }
  const sizes = lines.filter(l => l.text.length > 30).map(l => l.size).sort((a,b) => a-b);
  const body = sizes[Math.floor(sizes.length / 2)] ?? 0;
  const result: PdfSection[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let title = line.text.trim();
    if (!title || title.length > 130 || line.size < body) continue;
    const numbered = /^(\d{1,2}(?:\.\d{1,2})*)\.?(?:\s+\p{L}|$)/u.exec(title);
    const named = /^(?:chapter\s+\w+\b.*|introduction|abstract|conclusions?|references|bibliography|acknowledg[e]?ments|appendix(?:\s+\w+)?)$/i.test(title);
    if (!named && !(numbered && line.size > body * 1.025)) continue;
    if (/^\d+\.?$/.test(title)) title = 'Section ' + numbered?.[1];
    else if (numbered) {
      const next = lines[i + 1];
      if (next && next.font === line.font && next.size === line.size &&
          line.y > next.y && line.y - next.y < line.size * 1.5 && /^\p{Ll}/u.test(next.text)) {
        title += ' ' + next.text.trim();
        i++;
      }
    }
    const top = clamp(view.convertToViewportPoint(0, line.y + line.size)[1] / view.height);
    if ((top < .075 || top > .94) && /^\d+\s+/.test(title)) continue;
    result.push({ page: page.pageNumber, title, top, source: 'detected', depth: numbered ? numbered[1].split('.').length - 1 : 0 });
  }
  return result;
}

export async function readOutline(pdf: PDFDocumentProxy, detect: boolean, stale: () => boolean) {
  const sections: PdfSection[] = [];
  async function visit(items: Bookmark[], depth: number) {
    for (const item of items) {
      if (stale()) return;
      const link = await bookmark(pdf, item, depth).catch(() => undefined);
      if (link) sections.push(link);
      if (item.items?.length) await visit(item.items, depth + (link ? 1 : 0));
    }
  }
  await visit(await pdf.getOutline().catch(() => null) ?? [], 0);
  if (!sections.length && detect && pdf.numPages <= 100) {
    for (let n = 1; n <= pdf.numPages && !stale(); n++) {
      const items = await pdf.getPage(n).then(headings).catch(() => []);
      sections.push(...items);
    }
  }
  return sections;
}
