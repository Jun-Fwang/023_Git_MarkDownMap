import type { Element } from 'hast';
import type { Html } from 'mdast';

/** Whether raw HTML is a bare `<br>`. */
export const isLineBreak = (tag: string) => /^<br\s*\/?>$/i.test(tag.trim());

/**
 * Raw HTML is not rendered (it is dropped), except a bare `<br>`: the only way to put a
 * line break in a table cell (PRD P-17), which GitHub shows too. Other HTML stays dropped.
 */
export function htmlLineBreak(_state: unknown, node: Html): Element | undefined {
  return isLineBreak(node.value) ? { type: 'element', tagName: 'br', properties: {}, children: [] } : undefined;
}
