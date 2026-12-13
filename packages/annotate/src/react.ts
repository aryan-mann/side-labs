import { createElement, forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type { PdfViewerOptions } from './model.js';
import { mountPdfViewer, type PdfViewerHandle } from './viewer.js';

export interface PdfViewerProps extends PdfViewerOptions {
  className?: string;
}

const useBrowserLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** The browser renderer owns only the contents of this element. */
export const PdfViewer = forwardRef<Pick<PdfViewerHandle, 'getView'>, PdfViewerProps>(function PdfViewer({ className, ...options }, ref) {
  const root = useRef<HTMLDivElement>(null);
  const instance = useRef<PdfViewerHandle | null>(null);
  useImperativeHandle(ref, () => ({ getView: () => instance.current?.getView() ?? null }), []);
  useBrowserLayout(() => {
    if (instance.current) instance.current.update(options);
    else instance.current = mountPdfViewer(root.current!, options);
  });
  useBrowserLayout(() => () => {
    instance.current?.destroy();
    instance.current = null;
  }, []);
  return createElement('div', { ref: root, className });
});
