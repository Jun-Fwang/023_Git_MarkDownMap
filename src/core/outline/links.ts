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
 * Styles for a copy of nodes going into a document; lines inside the copy stay. In the
 * document it was taken from, a cut node also gets back its lines to and from other nodes,
 * and a line the original still has is not drawn twice. Another document has keys of its
 * own (`n1` there is some other node): every key changes and lines that leave the copy go.
 */
export function stylesForCopy(
  document: OutlineNode,
  copied: OutlineNode[],
  sameDocument: boolean,
): (style: NodeStyle, node: OutlineNode) => NodeStyle {
  const nodes = allNodes(document);
  const there = new Set(nodes.flatMap((n) => n.style?.key ?? []));
  const own = copied.flatMap((n) => allNodes(n)).flatMap((n) => n.style?.key ?? []);
  const kept = new Set(sameDocument ? own.filter((key) => !there.has(key)) : []);
  const taken = new Set([...usedKeys(document), ...kept]);
  const renamed = new Map(own.map((key) => [key, kept.has(key) ? key : freeKey(document, taken)]));
  const drawn = new Set(nodes.flatMap((n) => (n.style?.links ?? []).map((l) => `${l.to} ${n.title}`)));
  return (style, node) => {
    if (!style.key && !style.links) return style;
    const links = style.links?.flatMap((l) => {
      const to = renamed.get(l.to);
      if (to) return [{ ...l, to }];
      return sameDocument && !drawn.has(`${l.to} ${node.title}`) ? [l] : [];
    });
    return { ...style, key: style.key && renamed.get(style.key), links };
  };
}
