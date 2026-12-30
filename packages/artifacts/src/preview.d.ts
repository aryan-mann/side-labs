import type { Definition, Values } from './options.js';

export interface Hit {
  id: number;
  tag: string;
  /** Innermost text only; empty on containers with child elements. */
  text: string;
  /** Optional author metadata on the selected target, limited to 128 and 200 UTF-16 units. */
  designId?: string;
  designTitle?: string;
  /** Existing id attribute of the selected target, limited to 128 UTF-16 units. */
  elementId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface PreviewControls {
  /** Own exported function name. Defaults to 'default'. */
  component?: string;
  props?: Values;
  values?: Values;
  onOptions?: (definitions: Record<string, Definition>) => void;
  onInspect?: (hit: Hit | null) => void;
}
export interface PreviewSession {
  dispose(): void;
  /** Replace all root props, preserving React state. */
  setProps(props: Values): void;
  /** Replace all useOptions overrides. Omitted keys revert to their defaults. */
  setValues(values: Values): void;
  /** Coordinates are CSS pixels relative to the preview viewport. */
  inspectAt(x: number, y: number): void;
  highlight(id: number | null): void;
}
