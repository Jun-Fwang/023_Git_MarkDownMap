import type { PhrasingContent } from 'mdast';
import { canClose, canOpen, characterReference } from './attention';
import { labelText } from './label';
import { isLineBreak } from './lineBreak';
import { parseMarkdown } from './parse';
import { colorOfTag, isColorTag, type TextColor } from './textColor';

/**
 * A mind map node's name edited as it looks (PRD M-22): its markdown as runs of text with
 * their formats, and back. Every format and every character that is not written as it shows
 * (`\*`, `&amp;`) remembers its source, so what was not edited is written as it was.
 */
export type LabelFormat = 'color' | 'link' | 'strong' | 'emphasis' | 'delete' | 'code';

export interface LabelMark {
  type: LabelFormat;
  /** Source before and after the text: `**`, `<span style="color:red">`, `[` … `](url)`. */
  open: string;
  close: string;
}

export interface LabelRun {
  /** What is shown; `\n` for a line break. */
  text: string;
  /** Source of the text when it is not the text itself. */
  raw?: string;
  /** Shown and deleted as one (an image, an unknown tag), not typed in. */
  atom?: boolean;
  /** Outermost first. */
  marks: LabelMark[];
}

export const newMark = (type: 'strong' | 'emphasis' | 'delete'): LabelMark => ({ type, ...DELIMITERS[type] });
export const newColor = (color: TextColor): LabelMark => ({
  type: 'color',
  open: `<span style="color:${color}">`,
  close: '</span>',
});
export const BREAK = '<br>';

const DELIMITERS = {
  strong: { open: '**', close: '**' },
  emphasis: { open: '*', close: '*' },
  delete: { open: '~~', close: '~~' },
};
const isDelimiter = (m: LabelMark) => m.type in DELIMITERS;

// ----- markdown → runs -----------------------------------------------------------------------

/** A name is one line in the editor; a name written on several lines is joined with spaces. */
const oneLine = (source: string) => source.replace(/\s*\n\s*/g, ' ');

/** The inline content `kids` of `markdown`, up to `end`, as runs. */
export function labelRuns(markdown: string, kids: PhrasingContent[], end = Infinity): LabelRun[] {
  const runs: LabelRun[] = [];
  const startOf = (k: PhrasingContent) => k.position?.start.offset;
  const endOf = (k: PhrasingContent) => k.position?.end.offset;
  const push = (text: string, raw: string, marks: LabelMark[], atom = false) => {
    if (atom || text === '\n') runs.push({ text, raw, marks, ...(atom ? { atom } : {}) });
    else if (raw) runs.push(...textRuns(text, raw, marks));
  };
  const walk = (list: PhrasingContent[], marks: LabelMark[], from: number, to: number) => {
    for (let i = 0; i < list.length; i++) {
      const k = list[i];
      const start = startOf(k);
      const stop = endOf(k);
      if (start === undefined || stop === undefined) {
        // Made by the parser out of a part of the text (a mail address): no place of its own.
        let j = i;
        while (j + 1 < list.length && startOf(list[j + 1]) === undefined) j++;
        const a = i > 0 ? endOf(list[i - 1])! : from;
        const b = j + 1 < list.length ? startOf(list[j + 1])! : to;
        push(oneLine(labelText(list.slice(i, j + 1))), oneLine(markdown.slice(a, b)), marks);
        i = j;
        continue;
      }
      if (start >= end) return;
      const raw = oneLine(markdown.slice(start, Math.min(stop, end)));
      if (k.type === 'text') push(oneLine(k.value), raw, marks);
      else if (k.type === 'break') push('\n', BREAK, marks);
      else if (k.type === 'html') {
        const close = colorOfTag(k.value) ? list.findIndex((c, j) => j > i && isCloseTag(c)) : -1;
        if (close > 0) {
          const inner = list.slice(i + 1, close);
          const mark: LabelMark = { type: 'color', open: raw, close: (list[close] as { value: string }).value };
          walk(inner, [...marks, mark], stop, startOf(list[close])!);
          i = close;
        } else if (isLineBreak(k.value)) push('\n', raw, marks);
        else if (isColorTag(k.value)) push('', raw, marks, true);
        else push(raw, raw, marks);
      } else if (k.type === 'inlineCode') {
        const at = raw.indexOf(k.value);
        if (at > 0) runs.push({ text: k.value, marks: [...marks, codeMark(raw, at, k.value.length)] });
        else push(k.value, raw, marks, true);
      } else if ('children' in k && k.children.length && startOf(k.children[0]) !== undefined) {
        const inner = k.children as PhrasingContent[];
        const a = startOf(inner[0])!;
        const b = endOf(inner[inner.length - 1]) ?? stop;
        const mark: LabelMark = {
          type: k.type === 'strong' || k.type === 'emphasis' || k.type === 'delete' ? k.type : 'link',
          open: oneLine(markdown.slice(start, a)),
          close: oneLine(markdown.slice(b, stop)),
        };
        // A bare web address is a link made of nothing but its text.
        walk(inner, mark.open || mark.close ? [...marks, mark] : marks, a, b);
      } else push(labelText([k]), raw, marks, true);
    }
  };
  const last = kids[kids.length - 1];
  walk(kids, [], 0, last ? (endOf(last) ?? 0) : 0);
  return runs;
}

const isCloseTag = (k: PhrasingContent) => k.type === 'html' && isColorTag(k.value) && !colorOfTag(k.value);
const codeMark = (raw: string, at: number, length: number): LabelMark => ({
  type: 'code',
  open: raw.slice(0, at),
  close: raw.slice(at + length),
});

const REFERENCE = /^&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]*);/i;

/** Text and its source side by side: characters written another way (`\*`, `&amp;`) are runs of their own. */
function textRuns(text: string, raw: string, marks: LabelMark[]): LabelRun[] {
  if (text === raw) return [{ text, marks }];
  const runs: LabelRun[] = [];
  let plain = '';
  const special = (shown: string, source: string) => {
    if (plain) runs.push({ text: plain, marks });
    plain = '';
    runs.push({ text: shown, raw: source, marks });
  };
  let t = 0;
  let r = 0;
  while (r < raw.length && t < text.length) {
    const reference = REFERENCE.exec(raw.slice(r))?.[0];
    const shown = String.fromCodePoint(text.codePointAt(t)!);
    if (raw[r] === '\\' && raw[r + 1] === text[t] && /[!-/:-@[-`{-~]/.test(text[t])) {
      special(text[t], raw.slice(r, r + 2));
      r += 2;
      t += 1;
    } else if (reference && !text.startsWith(reference, t)) {
      special(shown, reference);
      r += reference.length;
      t += shown.length;
    } else if (raw[r] === text[t]) {
      plain += raw[r];
      r++;
      t++;
    } else break;
  }
  if (r < raw.length || t < text.length) return [{ text, raw, atom: true, marks }]; // not to be told apart
  if (plain) runs.push({ text: plain, marks });
  return runs;
}

// ----- runs → markdown -----------------------------------------------------------------------

const sameMark = (a: LabelMark, b: LabelMark) => a.type === b.type && a.open === b.open && a.close === b.close;
const has = (r: LabelRun, m: LabelMark) => r.marks.some((x) => sameMark(x, m));

/** Order of formats that begin and end together, unless the document had them otherwise. */
const RANK: LabelFormat[] = ['color', 'link', 'strong', 'emphasis', 'delete', 'code'];

/** Which formats were outside which (`strong>color`) in runs read from a document. */
export function nesting(runs: LabelRun[]): Set<string> {
  const seen = new Set<string>();
  for (const { marks } of runs)
    marks.forEach((m, i) => marks.slice(i + 1).forEach((inner) => seen.add(`${m.type}>${inner.type}`)));
  return seen;
}

/**
 * Runs written as markdown. What is typed is written as it is, so marks typed in it
 * (`**`, `[link](…)`) still format the name once saved, as in a table cell.
 * `order`: see nesting().
 */
export function runsToLabel(runs: LabelRun[], order: Set<string> = new Set()): string {
  const tidy = trimEdges(runs);
  const first = write(tidy, order);
  const want = look(tidy);
  if (readsAs(first, want)) return first;
  // `_a_` next to a letter, or marks that run into each other: write them another way.
  for (const emphasis of ['*', '_']) {
    const other = write(
      tidy.map((r) => ({ ...r, marks: r.marks.map((m) => plainMark(m, emphasis)) })),
      order,
    );
    if (readsAs(other, want)) return other;
  }
  return first;
}

const plainMark = (m: LabelMark, emphasis: string): LabelMark =>
  m.type === 'emphasis'
    ? { ...m, open: emphasis, close: emphasis }
    : isDelimiter(m)
      ? { ...m, ...newMark(m.type as 'strong') }
      : m;

/** Bold, italic and struck text cannot begin or end with a space: it goes outside the marks. */
function trimEdges(runs: LabelRun[]): LabelRun[] {
  const parts = runs.flatMap((r) =>
    r.raw !== undefined || r.atom || r.marks.some((m) => m.type === 'code')
      ? [{ ...r }]
      : r.text.split(/(\s+)/).flatMap((text) => (text ? [{ ...r, text }] : [])),
  );
  const blank = (r: LabelRun) => !r.atom && (r.raw === undefined || r.text === '\n') && !r.text.trim();
  for (let changed = true; changed;) {
    changed = false;
    parts.forEach((r, i) => {
      if (!blank(r)) return;
      const kept = r.marks.filter(
        (m) => !isDelimiter(m) || [parts[i - 1], parts[i + 1]].every((side) => side && has(side, m)),
      );
      if (kept.length < r.marks.length) changed = true;
      r.marks = kept;
    });
  }
  return parts;
}

interface Piece {
  text: string;
  kind: 'text' | 'raw' | 'tag' | 'open' | 'close';
}

function write(runs: LabelRun[], order: Set<string>): string {
  const pieces: Piece[] = [];
  const outside = (a: LabelMark, b: LabelMark) => {
    if (order.has(`${a.type}>${b.type}`) !== order.has(`${b.type}>${a.type}`)) return order.has(`${a.type}>${b.type}`);
    return RANK.indexOf(a.type) < RANK.indexOf(b.type);
  };
  const nest = (list: LabelRun[]) => {
    for (let i = 0; i < list.length;) {
      const { text, raw, marks } = list[i];
      if (!marks.length) {
        const last = pieces[pieces.length - 1];
        if (raw === undefined && last?.kind === 'text') last.text += text;
        else pieces.push({ text: raw ?? text, kind: raw === undefined ? 'text' : 'raw' });
        i++;
        continue;
      }
      // The format that goes on longest is outermost; code holds nothing but its text.
      const reach = (m: LabelMark) => {
        let j = i;
        while (j < list.length && has(list[j], m)) j++;
        return j;
      };
      const open = marks.filter((m) => m.type !== 'code');
      const mark = (open.length ? open : marks).reduce((a, b) =>
        reach(b) > reach(a) || (reach(b) === reach(a) && outside(b, a)) ? b : a,
      );
      const end = reach(mark);
      const delimiter = isDelimiter(mark);
      pieces.push({ text: mark.open, kind: delimiter ? 'open' : 'tag' });
      nest(list.slice(i, end).map((r) => ({ ...r, marks: r.marks.filter((m) => !sameMark(m, mark)) })));
      pieces.push({ text: mark.close, kind: delimiter ? 'close' : 'tag' });
      i = end;
    }
  };
  nest(runs);
  // A letter next to marks that touch punctuation (`배**(국산)**`) would keep them from
  // formatting: it is written as a character reference (see runsToMarkdown).
  const first = (s: string | undefined) => (s ? Array.from(s)[0] : '');
  const last = (s: string | undefined) => (s ? Array.from(s).pop()! : '');
  pieces.forEach((p, i) => {
    if (p.kind !== 'open' && p.kind !== 'close') return;
    let a = i - 1;
    while (pieces[a]?.kind === p.kind) a--;
    let b = i + 1;
    while (pieces[b]?.kind === p.kind) b++;
    const before = last(pieces[a]?.text);
    const after = first(pieces[b]?.text);
    if (p.kind === 'open' && pieces[a]?.kind === 'text' && !canOpen(before, after)) {
      let rest = pieces[a].text.slice(0, pieces[a].text.length - before.length);
      if (/(^|[^\\])(\\\\)*\\$/.test(rest)) rest += '\\'; // would escape the reference's `&`
      pieces[a].text = rest + characterReference(before);
    }
    if (p.kind === 'close' && pieces[b]?.kind === 'text' && !canClose(before, after))
      pieces[b].text = characterReference(after) + pieces[b].text.slice(after.length);
  });
  return pieces.map((p) => p.text).join('');
}

/** Each character shown with its formats; those of a space are not seen. */
const look = (runs: LabelRun[]): string =>
  runs
    .flatMap((r) => {
      const formats = r.marks.map((m) => (m.type === 'color' ? colorOfTag(m.open) : m.type)).sort();
      return Array.from(r.text, (ch) => (/\s/.test(ch) ? ch : ch + formats.join()));
    })
    .join('\u0000');

function readsAs(label: string, want: string): boolean {
  const markdown = `# ${label}`;
  const [heading] = parseMarkdown(markdown).children;
  return heading?.type === 'heading' && look(labelRuns(markdown, heading.children)) === want;
}
