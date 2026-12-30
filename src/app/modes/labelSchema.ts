import { Fragment, Schema, type Mark, type Node as PmNode } from '@milkdown/kit/prose/model';
import { toggleMark } from '@milkdown/kit/prose/commands';
import { EditorState, type Command, type Transaction } from '@milkdown/kit/prose/state';
import {
  BREAK,
  newColor,
  newMark,
  type LabelFormat,
  type LabelMark,
  type LabelRun,
} from '../../core/markdown/labelRuns';
import { COLOR_VALUES, colorFromCss, colorOfTag, type TextColor } from '../../core/markdown/textColor';

/**
 * The document of the mind map's name box (PRD M-22): one line of text with the formats of
 * labelRuns.ts as marks. A mark carries its markdown source, which never comes from pasted HTML.
 */
const source = { open: { default: '' }, close: { default: '' } };
const made = (m: LabelMark) => ({ open: m.open, close: m.close });

export const labelSchema = new Schema({
  nodes: {
    doc: { content: 'line' },
    line: { content: 'inline*', parseDOM: [{ tag: 'div' }, { tag: 'p' }], toDOM: () => ['div', 0] },
    text: { group: 'inline' },
    break: {
      group: 'inline',
      inline: true,
      selectable: false,
      attrs: { raw: { default: BREAK } },
      leafText: () => '\n',
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
    },
    atom: {
      group: 'inline',
      inline: true,
      attrs: { raw: {}, text: {} },
      leafText: (n) => String(n.attrs.text),
      toDOM: (n) => ['span', { class: 'mm-name-atom', title: String(n.attrs.raw) }, String(n.attrs.text)],
    },
  },
  marks: {
    color: {
      attrs: source,
      parseDOM: [
        {
          style: 'color',
          getAttrs: (value) => {
            const color = colorFromCss(String(value));
            return color && made(newColor(color));
          },
        },
      ],
      toDOM: (m) => ['span', { style: `color: ${COLOR_VALUES[colorOfTag(String(m.attrs.open)) ?? 'red']}` }, 0],
    },
    link: { attrs: source, inclusive: false, toDOM: () => ['span', 0] },
    strong: {
      attrs: source,
      parseDOM: [
        { tag: 'strong', attrs: made(newMark('strong')) },
        { tag: 'b', attrs: made(newMark('strong')) },
      ],
      toDOM: () => ['strong', 0],
    },
    emphasis: {
      attrs: source,
      parseDOM: [
        { tag: 'em', attrs: made(newMark('emphasis')) },
        { tag: 'i', attrs: made(newMark('emphasis')) },
      ],
      toDOM: () => ['em', 0],
    },
    delete: {
      attrs: source,
      parseDOM: [
        { tag: 'del', attrs: made(newMark('delete')) },
        { tag: 's', attrs: made(newMark('delete')) },
      ],
      toDOM: () => ['del', 0],
    },
    code: { attrs: source, toDOM: () => ['code', 0] },
    /** One character that is written another way: `*` as `\*`. */
    written: { attrs: { char: {}, raw: {} }, inclusive: false, toDOM: () => ['span', 0] },
  },
});

const { nodes, marks } = labelSchema;
const markOf = (m: LabelMark): Mark => marks[m.type].create(made(m));

export function docOf(runs: LabelRun[]): PmNode {
  const content = runs.flatMap((r): PmNode[] => {
    const own = r.marks.reduce((set, m) => markOf(m).addToSet(set), [] as readonly Mark[]);
    if (r.atom) return [nodes.atom.create({ raw: r.raw, text: r.text || '' }, null, own)];
    if (r.text === '\n') return [nodes.break.create({ raw: r.raw ?? BREAK }, null, own)];
    if (!r.text) return [];
    const written = r.raw === undefined ? own : marks.written.create({ char: r.text, raw: r.raw }).addToSet(own);
    return [labelSchema.text(r.text, written)];
  });
  return nodes.doc.create(null, nodes.line.create(null, Fragment.from(content)));
}

export function runsOf(doc: PmNode): LabelRun[] {
  const runs: LabelRun[] = [];
  doc.firstChild?.forEach((n) => {
    const own = n.marks.flatMap((m): LabelMark[] =>
      m.type === marks.written
        ? []
        : [{ type: m.type.name as LabelFormat, open: String(m.attrs.open), close: String(m.attrs.close) }],
    );
    if (n.type === nodes.break) runs.push({ text: '\n', raw: String(n.attrs.raw), marks: own });
    else if (n.type === nodes.atom)
      runs.push({ text: String(n.attrs.text), raw: String(n.attrs.raw), atom: true, marks: own });
    else {
      const text = (n.text ?? '').replace(/\u00a0/g, (c) => (n.marks.some((m) => m.attrs.char === c) ? c : ' '));
      const written = marks.written.isInSet(n.marks);
      if (!written) runs.push({ text, marks: own });
      // Neighbours written the same way are one text; anything typed into it is not.
      else
        for (const char of text)
          runs.push(
            char === written.attrs.char
              ? { text: char, raw: String(written.attrs.raw), marks: own }
              : { text: char, marks: own },
          );
    }
  });
  return runs;
}

export const toggleFormat = (type: 'strong' | 'emphasis' | 'delete'): Command =>
  toggleMark(marks[type], made(newMark(type)));

/** Gives the selection a colour (null: takes it away); with nothing selected, the next typing. As in Preview. */
export function colorLabel(state: EditorState, color: TextColor | null): Transaction {
  const { from, to, empty } = state.selection;
  const mark = color && markOf(newColor(color));
  const tr = state.tr;
  if (empty) {
    tr.removeStoredMark(marks.color);
    return mark ? tr.addStoredMark(mark) : tr;
  }
  tr.removeMark(from, to, marks.color);
  return mark ? tr.addMark(from, to, mark) : tr;
}

/** A line break in the name. It takes no formats: their marks would be written around it. */
export const breakLine = (state: EditorState): Transaction =>
  state.tr.replaceSelectionWith(nodes.break.create(), false).scrollIntoView();

/** Whether only a part of the text is bold (the rest of a heading's node is thinner then, PRD M-21). */
export function partlyBold(doc: PmNode): boolean {
  let bold = false;
  let normal = false;
  doc.descendants((n) => {
    if (!n.isText || !n.text?.trim()) return;
    if (marks.strong.isInSet(n.marks)) bold = true;
    else normal = true;
  });
  return bold && normal;
}
