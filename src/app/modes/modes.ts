export type Mode = 'editor' | 'preview' | 'mindmap';

/** The ways to view the open document (PRD C-2), in the order of their buttons. */
export const MODES: { id: Mode; label: string }[] = [
  { id: 'preview', label: 'Preview' },
  { id: 'mindmap', label: 'MindMap' },
  { id: 'editor', label: 'Plain text' },
];

export const modeLabel = (mode: Mode) => MODES.find((m) => m.id === mode)!.label;
