import { MARKS } from '../../core/outline/nodeStyle';

/** How the markers of a node look (PRD M-20), on the map and in the palette. */

const SYMBOLS: Record<string, string> = {
  star: '⭐',
  flag: '🚩',
  idea: '💡',
  question: '❓',
  warn: '⚠️',
  good: '👍',
};
const NAMES = new Map(MARKS.flatMap((k) => k.marks));

export const markName = (id: string) => NAMES.get(id) ?? id;

/** Class, text and filled part of a marker. */
export function markLook(id: string): { className: string; text: string; part?: string } {
  if (/^p\d$/.test(id)) return { className: `mm-mark priority ${id}`, text: id[1] };
  if (/^t\d+$/.test(id)) return { className: 'mm-mark progress', text: '', part: `${id.slice(1)}%` };
  return { className: 'mm-mark symbol', text: SYMBOLS[id] ?? '' };
}

export function createMark(id: string): HTMLElement {
  const { className, text, part } = markLook(id);
  const mark = document.createElement('span');
  mark.className = className;
  mark.textContent = text;
  mark.title = markName(id);
  if (part) mark.style.setProperty('--part', part);
  return mark;
}
