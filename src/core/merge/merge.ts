import type { TextEdit } from '../treeOps/treeOps';
import { replaceEdit } from '../fs/outside';

/**
 * Line-by-line merge of two texts that were both made from `base` (PRD C-22). Lines are
 * only chosen, never rewritten, so what nobody changed stays as it was. Texts are split at
 * `\n`: a line break at the end is an empty last line, and lines never run together.
 */

/** Lines `[from, to)` of the old text become `lines`. */
interface Hunk {
  from: number;
  to: number;
  lines: string[];
}

/** Lines both versions agree on, or a place where the user has to choose. */
export type Chunk = { same: string[] } | { same?: undefined; mine: string[]; theirs: string[] };
export type Pick = 'mine' | 'theirs' | 'both';

/** With more changed lines than this the rest counts as one change (time and memory grow with its square). */
const MAX_CHANGES = 1500;

/** What changed from `a` to `b` (Myers' algorithm), in order. */
export function diffLines(a: string[], b: string[]): Hunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let n = a.length;
  let m = b.length;
  while (n > start && m > start && a[n - 1] === b[m - 1]) {
    n--;
    m--;
  }
  if (n === start && m === start) return [];
  const whole = [{ from: start, to: n, lines: b.slice(start, m) }];
  if (n === start || m === start) return whole;

  const N = n - start;
  const M = m - start;
  const most = Math.min(N + M, MAX_CHANGES);
  const v = new Int32Array(2 * most + 3);
  const at = most + 1;
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= most && found < 0; d++) {
    trace.push(v.slice(at - d - 1, at + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[at + k - 1] < v[at + k + 1]) ? v[at + k + 1] : v[at + k - 1] + 1;
      while (x < N && x - k < M && a[start + x] === b[start + x - k]) x++;
      v[at + k] = x;
      if (x >= N && x - k >= M) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return whole;

  // Back from the end: every step is one line taken out of `a` or put in from `b`.
  const hunks: Hunk[] = [];
  let x = N;
  let y = M;
  for (let d = found; d > 0; d--) {
    const before = trace[d];
    const mid = d + 1;
    const k = x - y;
    const down = k === -d || (k !== d && before[mid + k - 1] < before[mid + k + 1]);
    const px = before[mid + (down ? k + 1 : k - 1)];
    const py = px - (down ? k + 1 : k - 1);
    const line = down ? [b[start + py]] : [];
    const step = { from: start + px, to: start + px + (down ? 0 : 1), lines: line };
    const next = hunks[0];
    if (next && next.from === step.to) {
      next.from = step.from;
      next.lines.unshift(...line);
    } else hunks.unshift(step);
    x = px;
    y = py;
  }
  return hunks;
}

/** Whether changes of the two sides are about the same place. */
function touch(h: Hunk, k: Hunk): boolean {
  const empty = h.from === h.to;
  if (empty && k.from === k.to) return h.from === k.from;
  if (!empty && k.from !== k.to) return h.from < k.to && k.from < h.to;
  const [point, range] = empty ? [h.from, k] : [k.from, h];
  if (point > range.from && point < range.to) return true;
  // Lines added right beside lines that were only reworded: both can stay.
  return (point === range.from || point === range.to) && range.lines.length !== range.to - range.from;
}

/** `base[lo, hi)` with one side's changes. */
function applied(base: string[], hunks: Hunk[], lo: number, hi: number): string[] {
  const out: string[] = [];
  let pos = lo;
  for (const h of hunks) {
    out.push(...base.slice(pos, h.from), ...h.lines);
    pos = h.to;
  }
  return [...out, ...base.slice(pos, hi)];
}

export function merge3(baseText: string, mineText: string, theirsText: string): Chunk[] {
  const base = baseText.split('\n');
  const mine = diffLines(base, mineText.split('\n'));
  const theirs = diffLines(base, theirsText.split('\n'));
  const chunks: Chunk[] = [];
  const keep = (lines: string[]) => {
    const last = chunks[chunks.length - 1];
    if (!lines.length) return;
    if (last?.same) for (const l of lines) last.same.push(l);
    else chunks.push({ same: lines.slice() });
  };
  let pos = 0;
  let i = 0;
  let j = 0;
  while (i < mine.length || j < theirs.length) {
    const m: Hunk[] = [];
    const t: Hunk[] = [];
    const a = mine[i];
    const b = theirs[j];
    const mineFirst = !b || (a && (a.from < b.from || (a.from === b.from && a.to <= b.to)));
    if (mineFirst) m.push(mine[i++]);
    else t.push(theirs[j++]);
    for (let more = true; more;) {
      more = false;
      if (i < mine.length && t.some((h) => touch(h, mine[i]))) {
        m.push(mine[i++]);
        more = true;
      }
      if (j < theirs.length && m.some((h) => touch(h, theirs[j]))) {
        t.push(theirs[j++]);
        more = true;
      }
    }
    const all = [...m, ...t];
    const lo = Math.min(...all.map((h) => h.from));
    const hi = Math.max(...all.map((h) => h.to));
    keep(base.slice(pos, lo));
    pos = hi;
    if (!t.length || !m.length) {
      keep(applied(base, all, lo, hi));
      continue;
    }
    const ours = applied(base, m, lo, hi);
    const other = applied(base, t, lo, hi);
    let head = 0;
    while (head < ours.length && head < other.length && ours[head] === other[head]) head++;
    let tail = 0;
    const most = Math.min(ours.length, other.length) - head;
    while (tail < most && ours[ours.length - 1 - tail] === other[other.length - 1 - tail]) tail++;
    keep(ours.slice(0, head));
    if (head + tail < Math.max(ours.length, other.length))
      chunks.push({
        mine: ours.slice(head, ours.length - tail),
        theirs: other.slice(head, other.length - tail),
      });
    keep(ours.slice(ours.length - tail));
  }
  keep(base.slice(pos));
  return chunks;
}

export const conflictsIn = (chunks: Chunk[]) => chunks.filter((c) => !c.same).length;

/** The merged text, with one pick per conflict. */
export function joinChunks(chunks: Chunk[], picks: Pick[] = []): string {
  let n = 0;
  return chunks
    .flatMap((c) => {
      if (c.same) return c.same;
      const pick = picks[n++];
      if (!pick) throw new Error('a conflict was not decided');
      return pick === 'both' ? [...c.mine, ...c.theirs] : c[pick];
    })
    .join('\n');
}

// ----- names the mind map gives (`key` of a line's end, `sum` / `frame` groups) -----

const NAMED = ['key', 'sum', 'frame'] as const;
const COMMENT = /<!--\s*mm:.*?-->/g;
const fieldOf = (name: string) => new RegExp(`"${name}":("(?:[^"\\\\]|\\\\.)*")`, 'g');

/** How often each value (as JSON) of a field stands in the mind-map comments. */
function valuesOf(text: string, field: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const [comment] of text.matchAll(COMMENT))
    for (const [, value] of comment.matchAll(fieldOf(field))) found.set(value, (found.get(value) ?? 0) + 1);
  return found;
}

/**
 * Both sides may have given a new line or group the same name (`n1`, `요약`): merged, the
 * line would end at the wrong node, and two groups would become one. Mine gets another name.
 */
function withOwnNames(base: string, mine: string, theirs: string, chunks: Chunk[]): string {
  const merged = chunks.flatMap((c) => c.same ?? []).join('\n');
  let out = mine;
  for (const field of NAMED) {
    const [inBase, inMine, inTheirs, inMerged] = [base, mine, theirs, merged].map((t) => valuesOf(t, field));
    for (const [value, count] of inMine) {
      const others = inTheirs.get(value);
      if (inBase.has(value) || !others || (inMerged.get(value) ?? 0) <= Math.max(count, others)) continue;
      const name = JSON.parse(value) as string;
      const taken = (v: string) => inMine.has(v) || inTheirs.has(v);
      let n = 2;
      const free = () => JSON.stringify(field === 'key' ? `${name}_${n}` : `${name} ${n}`);
      while (taken(free())) n++;
      const fields = field === 'key' ? ['key', 'to'] : [field];
      out = out.replace(COMMENT, (comment) =>
        fields.reduce((c, f) => c.replace(fieldOf(f), (all, v) => (v === value ? `"${f}":${free()}` : all)), comment),
      );
    }
  }
  return out;
}

/** `merge3` for the app's documents. */
export function mergeDocs(base: string, mine: string, theirs: string): Chunk[] {
  const chunks = merge3(base, mine, theirs);
  const own = withOwnNames(base, mine, theirs, chunks);
  return own === mine ? chunks : merge3(base, own, theirs);
}

/** The edits that turn `from` into `to`, one per changed place, so a caret elsewhere stays. */
export function lineEdits(from: string, to: string): TextEdit[] {
  const lines = from.split('\n');
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) {
    starts.push(at);
    at += l.length + 1;
  }
  return diffLines(lines, to.split('\n')).map((h) => {
    const text = h.lines.join('\n');
    if (h.from === h.to)
      return h.from < lines.length
        ? { from: starts[h.from], to: starts[h.from], insert: text + '\n' }
        : { from: from.length, to: from.length, insert: '\n' + text };
    const end = starts[h.to - 1] + lines[h.to - 1].length;
    if (h.lines.length) {
      const e = replaceEdit(from.slice(starts[h.from], end), text);
      return { from: starts[h.from] + e.from, to: starts[h.from] + e.to, insert: e.insert };
    }
    if (h.to < lines.length) return { from: starts[h.from], to: starts[h.to], insert: '' };
    return { from: Math.max(0, starts[h.from] - 1), to: end, insert: '' };
  });
}
