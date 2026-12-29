/**
 * What the mind map keeps about one node, in the markdown itself as an HTML comment at
 * the end of the node's line (PRD M-10, decision D-9):
 *
 *   ## 기능 <!-- mm:{"bg":"#f28b82","bold":true,"shape":"pill"} -->
 *   - 에디터 <!-- mm:{"bg":"#a7ffeb"} -->
 *
 * Renderers (Preview, VS Code, GitHub) hide HTML comments, so the file stays
 * readable markdown. Unknown keys and bad values are ignored, never an error.
 */

export type NodeShape = 'rect' | 'round' | 'pill';

export interface NodeStyle {
  /** Fill color, `#rrggbb`. */
  bg?: string;
  bold?: boolean;
  shape?: NodeShape;
  /** Shown width of the node's image in CSS pixels (its own size, up to a limit, when absent). */
  iw?: number;
  /** Name of the summary the node is gathered into, and of the frame around it (groups.ts). */
  sum?: string;
  frame?: string;
}

export const IMAGE_WIDTH = { min: 24, max: 1200 };

const COMMENT = /^<!--\s*mm:([\s\S]*?)\s*-->$/;
const HEX = /^#[0-9a-f]{6}$/i;
const SHAPES: readonly NodeShape[] = ['rect', 'round', 'pill'];

/** Reads an `<!-- mm:{...} -->` comment. Returns null when `html` is not one. */
export function parseStyleComment(html: string): NodeStyle | null {
  const m = COMMENT.exec(html.trim());
  if (!m) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(m[1]);
  } catch {
    return {};
  }
  return cleanStyle(raw);
}

/** One line of typed text, or undefined when there is none. */
const line = (value: unknown) =>
  (typeof value === 'string' && value.replace(/\s+/g, ' ').trim().slice(0, 200)) || undefined;

/** Keeps only valid fields, in the order they are written to the file. */
export function cleanStyle(raw: unknown): NodeStyle {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const style: NodeStyle = {};
  if (typeof r.bg === 'string' && HEX.test(r.bg)) style.bg = r.bg.toLowerCase();
  if (r.bold === true) style.bold = true;
  if (typeof r.shape === 'string' && (SHAPES as readonly string[]).includes(r.shape)) {
    style.shape = r.shape as NodeShape;
  }
  if (typeof r.iw === 'number' && r.iw >= IMAGE_WIDTH.min && r.iw <= IMAGE_WIDTH.max) style.iw = Math.round(r.iw);
  const sum = line(r.sum);
  if (sum) style.sum = sum;
  const frame = line(r.frame);
  if (frame) style.frame = frame;
  return style;
}

/** The comment for a style, or '' for an empty style. */
export function styleComment(style: NodeStyle): string {
  const clean = cleanStyle(style);
  if (!Object.keys(clean).length) return '';
  // Typed text must not end the comment (`-->`) or pair up with a backtick in the label.
  const json = JSON.stringify(clean).replace(/>/g, '\\u003e').replace(/--/g, '-\\u002d').replace(/`/g, '\\u0060');
  return `<!-- mm:${json} -->`;
}
