import { autoUpdate, computePosition, flip, hide, offset, shift, size } from '@floating-ui/dom';
import type { ClientRectObject, Placement, ReferenceElement, VirtualElement } from '@floating-ui/dom';

const padding = 8;
/** The virtual anchor follows the PM caret/range instead of adding a span to the document. */
export function virtualAnchor(contextElement: Element, rect: () => Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>): VirtualElement {
  return {
    contextElement,
    getBoundingClientRect(): ClientRectObject {
      const { left, right, top, bottom } = rect();
      return { x: left, y: top, left, right, top, bottom, width: right - left, height: bottom - top };
    },
  };
}

/** Viewport-aware placement with observers only while the popup is open. */
export function floatingSurface(element: HTMLElement) {
  let reference: ReferenceElement | undefined;
  let placement: Placement;
  let stop: (() => void) | undefined;
  let generation = 0;
  function update() {
    if (!reference || element.hidden) return;
    const id = ++generation;
    void computePosition(reference, element, {
      strategy: 'fixed', placement,
      middleware: [
        offset(6), flip({ padding }), shift({ padding }),
        size({ padding, apply({ availableHeight, availableWidth }) {
          if (id !== generation) return;
          element.style.setProperty('--ble-popup-height', `${Math.max(0, Math.floor(availableHeight))}px`);
          element.style.setProperty('--ble-popup-width', `${Math.max(0, Math.floor(availableWidth))}px`);
        } }),
        hide({ padding }),
      ],
    }).then(({ x, y, middlewareData, placement: actual }) => {
      if (id !== generation) return;
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      element.dataset.placement = actual;
      element.toggleAttribute('data-anchor-hidden', !!middlewareData.hide?.referenceHidden);
      element.removeAttribute('data-positioning');
    });
  }
  function close() {
    if (!reference && element.hidden) return;
    generation++;
    stop?.();
    stop = undefined;
    reference = undefined;
    element.hidden = true;
    element.removeAttribute('data-positioning');
    element.removeAttribute('data-anchor-hidden');
    element.removeAttribute('data-placement');
    element.style.removeProperty('--ble-popup-width');
    element.style.removeProperty('--ble-popup-height');
  }
  function show(next: ReferenceElement, at: Placement) {
    if (next === reference && at === placement && !element.hidden) { update(); return; }
    close();
    reference = next;
    placement = at;
    element.setAttribute('data-positioning', '');
    element.hidden = false;
    stop = autoUpdate(next, element, update);
  }
  return { close, show };
}
