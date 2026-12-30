import type { Rect } from '../types.js';

export type Camera = { x: number; y: number; zoom: number };
export type Size = { width: number; height: number };
export const identity: Camera = { x: 0, y: 0, zoom: 1 };
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export function fit(rects: Rect[], area: Size): Camera {
  if (!rects.length || !area.width || !area.height) return identity;
  const left = Math.min(...rects.map(b => b.x));
  const top = Math.min(...rects.map(b => b.y));
  const w = Math.max(...rects.map(b => b.x + b.width)) - left;
  const h = Math.max(...rects.map(b => b.y + b.height)) - top;
  const sideMargin = area.width < 600 ? 17 : 30;
  const zoom = clamp(Math.min((area.width - sideMargin * 2) / w, (area.height - 160) / h), .01, 1);
  return {
    x: Math.round((area.width - w * zoom) / 2 - left * zoom),
    y: Math.round((area.height - h * zoom) / 2 - top * zoom + 6), zoom,
  };
}

export function zoomAt(camera: Camera, x: number, y: number, target: number): Camera {
  const zoom = clamp(target, .01, 4);
  const ratio = zoom / camera.zoom;
  return { x: x + (camera.x - x) * ratio, y: y + (camera.y - y) * ratio, zoom };
}

export function project(rect: Rect, camera: Camera): Rect {
  const { zoom, x, y } = camera;
  return { x: x + rect.x * zoom, y: y + rect.y * zoom, width: rect.width * zoom, height: rect.height * zoom };
}

export type Handle = 'nw' | 'ne' | 'sw' | 'se';
export function adjust(rect: Rect, dx: number, dy: number, handle?: Handle): Rect {
  const { x, y, width, height } = rect;
  if (!handle) return { x: clamp(x + dx, -100_000, 100_000), y: clamp(y + dy, -100_000, 100_000), width, height };
  const west = handle.endsWith('w'), north = handle.startsWith('n');
  const w = clamp(width + (west ? -dx : dx), 1, 8192);
  const h = clamp(height + (north ? -dy : dy), 1, 8192);
  return { x: clamp(x + (west ? width - w : 0), -100_000, 100_000), y: clamp(y + (north ? height - h : 0), -100_000, 100_000), width: w, height: h };
}
