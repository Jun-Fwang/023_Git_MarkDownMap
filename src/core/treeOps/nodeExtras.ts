/** Edits of what the mind map adds to a node: relationship lines and places set by hand (PRD M-15, M-20). */
import { freeKey, linksOf, type Link } from '../outline/links';
import type { Offset } from '../outline/nodeStyle';
import { allNodes, type OutlineNode } from '../outline/outline';
import { canHoldStyle, changeStyles, topmost, type TreeOpResult } from './treeOps';

/** Draws a line from one node to another; null when there is one already or a node cannot have one. */
export function addLink(
  text: string,
  root: OutlineNode,
  fromId: string,
  toId: string,
): (TreeOpResult & { key: string }) | null {
  const nodes = allNodes(root);
  const from = nodes.find((n) => n.id === fromId);
  const to = nodes.find((n) => n.id === toId);
  if (!from || !to || from === to || !canHoldStyle(from) || !canHoldStyle(to)) return null;
  if (linksOf(root).some((l) => l.fromId === fromId && l.toId === toId)) return null;
  // A key that another node has too (copied in a text editor) would not lead here.
  const own = to.style?.key;
  const key = own && nodes.find((n) => n.style?.key === own) === to ? own : freeKey(root);
  const result = changeStyles(text, root, [fromId, toId], (style, n) =>
    n === to ? { ...style, key } : { ...style, links: [...(style.links ?? []), { to: key }] },
  );
  return result && { ...result, key };
}

/** Names a line ('' for no name), or takes it away (`name` null). */
export function changeLink(
  text: string,
  root: OutlineNode,
  link: Pick<Link, 'fromId' | 'key'>,
  name: string | null,
): TreeOpResult | null {
  const all = linksOf(root);
  const toId = all.find((l) => l.fromId === link.fromId && l.key === link.key)?.toId;
  const last = name === null && all.filter((l) => l.key === link.key).length === 1;
  return changeStyles(text, root, [link.fromId, ...(last && toId ? [toId] : [])], (style, n) => ({
    ...style,
    ...(n.id === toId ? { key: undefined } : {}),
    ...(n.id === link.fromId
      ? {
          links: style.links?.flatMap((l) =>
            l.to !== link.key ? [l] : name === null ? [] : [{ to: l.to, text: name }],
          ),
        }
      : {}),
  }));
}

/** Moves nodes from where a layout puts them; what hangs on them comes along. */
export function offsetNodes(
  text: string,
  root: OutlineNode,
  ids: string[],
  layout: string,
  by: Offset,
): TreeOpResult | null {
  const moved = topmost(root, ids).filter((n) => n.kind !== 'root');
  return changeStyles(
    text,
    root,
    moved.map((n) => n.id),
    (style) => {
      const [x, y] = style.pos?.[layout] ?? [0, 0];
      return { ...style, pos: { ...style.pos, [layout]: [x + by[0], y + by[1]] } };
    },
  );
}

/** Puts nodes back where a layout has them. */
export function resetOffsets(text: string, root: OutlineNode, ids: string[], layout: string): TreeOpResult | null {
  return changeStyles(text, root, ids, (style) => {
    const pos = { ...style.pos };
    delete pos[layout];
    return { ...style, pos };
  });
}
