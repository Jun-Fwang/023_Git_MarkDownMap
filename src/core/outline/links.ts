import type { NodeStyle } from './nodeStyle';
import { allNodes, type OutlineNode } from './outline';

/**
 * Relationship lines between any two nodes (PRD M-20). The node a line goes to has a short
 * `key` in its style comment, and the node it starts from lists that key in `links`, so
 * both can be moved or renamed. A line to a node that is gone is not shown.
 */
export interface Link {
  fromId: string;
  toId: string;
  key: string;
  text: string;
}

export function linksOf(root: OutlineNode): Link[] {
  const nodes = allNodes(root);
  const byKey = new Map<string, string>();
  for (const n of nodes) if (n.style?.key && !byKey.has(n.style.key)) byKey.set(n.style.key, n.id);
  return nodes.flatMap((n) =>
    (n.style?.links ?? []).flatMap(({ to, text }) => {
      const toId = byKey.get(to);
      return toId && toId !== n.id ? [{ fromId: n.id, toId, key: to, text: text ?? '' }] : [];
    }),
  );
}

/** Ids of lines live beside node and group ids in the mind map. */
export const linkId = (l: Pick<Link, 'fromId' | 'key'>) => `link|${l.fromId}|${l.key}`;

export function parseLinkId(id: string): Pick<Link, 'fromId' | 'key'> | null {
  const m = /^link\|([^|]*)\|(\w+)$/.exec(id);
  return m ? { fromId: m[1], key: m[2] } : null;
}

/** Every key in use, also by a line whose node is gone: a new node must not get that line. */
const usedKeys = (root: OutlineNode) =>
  new Set(allNodes(root).flatMap((n) => [n.style?.key ?? '', ...(n.style?.links ?? []).map((l) => l.to)]));

export function freeKey(root: OutlineNode, taken = usedKeys(root)): string {
  let n = 1;
  while (taken.has(`n${n}`)) n++;
  taken.add(`n${n}`);
  return `n${n}`;
}

/**
 * Styles for a copy of nodes going into a document: keys that are taken there change, lines
 * inside the copy follow, and a line the original still has is not drawn twice.
 */
export function stylesForCopy(document: OutlineNode, copied: OutlineNode[]): (style: NodeStyle) => NodeStyle {
  const taken = usedKeys(document);
  const there = new Set(allNodes(document).flatMap((n) => n.style?.key ?? []));
  const drawn = new Set(linksOf(document).map((l) => `${l.key} ${l.text}`));
  const own = copied.flatMap((n) => allNodes(n)).flatMap((n) => n.style?.key ?? []);
  // After cutting, the key is only left in lines to the node: it takes them up again.
  const renamed = new Map(own.map((key) => [key, there.has(key) ? freeKey(document, taken) : key]));
  return (style) => {
    if (!style.key && !style.links) return style;
    const links = style.links?.flatMap((l) => {
      const to = renamed.get(l.to);
      if (to) return [{ ...l, to }];
      return drawn.has(`${l.to} ${l.text ?? ''}`) ? [] : [l];
    });
    return { ...style, key: style.key && renamed.get(style.key), links };
  };
}
