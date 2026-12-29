import type { NodeStyle } from './nodeStyle';
import type { OutlineNode } from './outline';

/**
 * Neighbouring nodes gathered by the mind map (PRD M-18): `sum` is a summary — a bracket
 * with one node for all of them — and `frame` a border around them.
 *
 * A group has no record of its own. Each member's style comment names it, and it spans
 * the first to the last sibling with that name, so moving, adding or deleting nodes (here
 * or in a text editor) cannot leave a group that points at the wrong nodes.
 */
export type GroupKind = 'sum' | 'frame';
export const GROUP_KINDS: readonly GroupKind[] = ['sum', 'frame'];

export interface Group {
  kind: GroupKind;
  parentId: string;
  /** Text of the summary node or label of the frame; unique among the parent's groups of the kind. */
  name: string;
  /** Child indexes, both included. */
  first: number;
  last: number;
}

export function groupsOf(parent: OutlineNode, kind: GroupKind): Group[] {
  const groups = new Map<string, Group>();
  parent.children.forEach((child, i) => {
    const name = child.style?.[kind];
    if (!name) return;
    const group = groups.get(name);
    if (group) group.last = i;
    else groups.set(name, { kind, parentId: parent.id, name, first: i, last: i });
  });
  return [...groups.values()];
}

/** `name`, or with a number when the parent already has such a group. */
export function freeGroupName(parent: OutlineNode, kind: GroupKind, name: string): string {
  const taken = new Set(groupsOf(parent, kind).map((g) => g.name));
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name} ${n}`;
  return free;
}

/** Ids of groups live beside node ids in the mind map ("root/0" never contains "|"). */
export const groupId = (g: Pick<Group, 'kind' | 'parentId' | 'name'>) => `${g.kind}|${g.parentId}|${g.name}`;

export function parseGroupId(id: string): Pick<Group, 'kind' | 'parentId' | 'name'> | null {
  const m = /^(sum|frame)\|([^|]*)\|([\s\S]*)$/.exec(id);
  return m ? { kind: m[1] as GroupKind, parentId: m[2], name: m[3] } : null;
}

/** A style without membership of a kind. */
export const withoutGroup = (style: NodeStyle, kind: GroupKind): NodeStyle => ({ ...style, [kind]: undefined });
