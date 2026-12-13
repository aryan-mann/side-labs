import type { PageViewport } from 'pdfjs-dist';
import type { PdfRect } from './model.js';

type Bounds = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>;

function ordered(ax: number, ay: number, bx: number, by: number): PdfRect {
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

export function toPdfRect(view: PageViewport, bounds: Bounds, ax: number, ay: number, bx: number, by: number): PdfRect | null {
  if (!bounds.width || !bounds.height) return null;
  const point = (x: number, y: number) => view.convertToPdfPoint(
    Math.max(0, Math.min(1, (x - bounds.left) / bounds.width)) * view.width,
    Math.max(0, Math.min(1, (y - bounds.top) / bounds.height)) * view.height,
  );
  const [x0, y0] = point(ax, ay);
  const [x1, y1] = point(bx, by);
  return x0 === x1 || y0 === y1 ? null : ordered(x0, y0, x1, y1);
}

export function displayRect(view: PageViewport, [x0, y0, x1, y1]: PdfRect) {
  const [ax, ay] = view.convertToViewportPoint(x0, y0);
  const [bx, by] = view.convertToViewportPoint(x1, y1);
  const [left, top, right, bottom] = ordered(ax, ay, bx, by);
  return {
    left: left / view.width, top: top / view.height,
    width: (right - left) / view.width, height: (bottom - top) / view.height,
  };
}
