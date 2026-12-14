// Controlled zoom can arrive after pointerup. Keep the preview until layout
// has sized the slots, then apply its scroll position before virtualizing.
export const pendingZoom = new WeakMap<HTMLElement, (zoom?: number) => boolean>();
