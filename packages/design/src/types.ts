import type { PreviewParent } from '@side-labs/artifacts/runner';
export type { Hit, PreviewSession as Preview } from '@side-labs/artifacts/runner';
import type { Definition, Values } from '@side-labs/artifacts/options';
export type { Definition, Values, Primitive } from '@side-labs/artifacts/options';
export type Board = {
  id: string; component: string; title: string;
  x: number; y: number; width: number; height: number; options: Values;
};
export type Page = { title: string; boards: Board[] };
export type DocumentModel = {
  pages: Page[]; options: Record<string, Definition>; values: Values; explicit: boolean;
};
export type Rect = { x: number; y: number; width: number; height: number };
export type DesignPick = Rect & {
  designId?: string; designTitle?: string; elementId?: string;
  boardId: string; boardTitle: string; component: string; tag: string; text: string; comment: string;
};
export type RunPreview = PreviewParent['runPreview'];
export type DesignDiscussion = {
  id: string; anchor: DesignPick; outdated: boolean; resolved: boolean;
  messages: {author: 'user' | 'assistant'; body: string; createdAt: number}[];
};
export type DiscussionChange =
  | { type: 'create'; anchor: DesignPick }
  | { type: 'reply'; id: string; body: string }
  | { type: 'resolve'; id: string; resolved: boolean };
export type HostProps = {
  discussions?: DesignDiscussion[];
  onDiscussionChange?(change: DiscussionChange): Promise<void>;
  source: string;
  onChange?(source: string): void;
  onPick?(pick: DesignPick): void;
  picking?: boolean;
  onPickingChange?(value: boolean): void;
  revealPick?: DesignPick | null;
};
export type ArtifactEditorProps = HostProps & { runPreview: RunPreview };
