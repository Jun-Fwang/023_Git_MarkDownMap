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
  /** Markers before the label, from MARKS (PRD M-20). */
  marks?: string[];
  /** A note shown on demand; may have several lines. */
  note?: string;
  /** How far the node was moved by hand from where a layout puts it, per layout. */
  pos?: Record<string, Offset>;
  /** Name that relationship lines use for this node, and the lines from it (links.ts). */
  key?: string;
  links?: NodeLink[];
}

export type Offset = [number, number];
export interface NodeLink {
  to: string;
  text?: string;
}

/** Markers by kind; a node has at most one of a kind that is `single`. */
export const MARKS: readonly { name: string; single: boolean; marks: readonly [string, string][] }[] = [
  {
    name: '우선순위',
    single: true,
    marks: [1, 2, 3, 4, 5].map((n) => [`p${n}`, `우선순위 ${n}`]),
  },
  {
    name: '진행',
    single: true,
    marks: [0, 25, 50, 75, 100].map((n) => [`t${n}`, `진행 ${n}%`]),
  },
  {
    name: '표시',
    single: false,
    marks: [
      ['star', '별'],
      ['flag', '깃발'],
      ['idea', '아이디어'],
      ['question', '질문'],
      ['warn', '주의'],
      ['good', '좋음'],
    ],
  },
];

/** Puts a marker on or takes it off; another one of a `single` kind gives way. */
export function toggleMark(marks: readonly string[] | undefined, mark: string): string[] | undefined {
  const own = marks ?? [];
  if (own.includes(mark)) return own.filter((m) => m !== mark);
  const kind = MARKS.find((k) => k.marks.some(([id]) => id === mark));
  return [...own.filter((m) => !kind?.single || !kind.marks.some(([id]) => id === m)), mark];
}

export const IMAGE_WIDTH = { min: 24, max: 1200 };

const NOTE_MAX = 5000;
const OFFSET_MAX = 20000;
const LINK_KEY = /^[a-z0-9]{1,20}$/i;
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
  (typeof value === 'string' &&
    value
      .replace(/[\s\p{Cc}]+/gu, ' ')
      .trim()
      .slice(0, 200)) ||
  undefined;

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
  if (Array.isArray(r.marks)) {
    // In the order of MARKS, one of each `single` kind.
    const marks = MARKS.flatMap((k) => {
      const own = k.marks.map(([id]) => id).filter((id) => (r.marks as unknown[]).includes(id));
      return k.single ? own.slice(0, 1) : own;
    });
    if (marks.length) style.marks = marks;
  }
  if (typeof r.note === 'string') {
    const note = r.note
      .replace(/\r\n?/g, '\n')
      .replace(/(?![\n\t])\p{Cc}/gu, '')
      .trim()
      .slice(0, NOTE_MAX);
    if (note) style.note = note;
  }
  if (r.pos && typeof r.pos === 'object') {
    const pos = Object.entries(r.pos).flatMap(([layout, at]): [string, Offset][] => {
      if (!/^[a-zA-Z]{1,40}$/.test(layout) || !Array.isArray(at) || at.length !== 2) return [];
      const [x, y] = at.map((v) => (typeof v === 'number' && Math.abs(v) <= OFFSET_MAX ? Math.round(v) : NaN));
      return Number.isNaN(x + y) || (!x && !y) ? [] : [[layout, [x, y]]];
    });
    if (pos.length) style.pos = Object.fromEntries(pos);
  }
  if (typeof r.key === 'string' && LINK_KEY.test(r.key)) style.key = r.key;
  if (Array.isArray(r.links)) {
    const links = new Map<string, NodeLink>();
    for (const l of r.links as Record<string, unknown>[]) {
      if (typeof l?.to !== 'string' || !LINK_KEY.test(l.to) || links.has(l.to)) continue;
      const text = line(l.text);
      links.set(l.to, text ? { to: l.to, text } : { to: l.to });
    }
    if (links.size) style.links = [...links.values()];
  }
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
