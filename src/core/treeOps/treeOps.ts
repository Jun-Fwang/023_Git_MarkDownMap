/**
 * treeOps — mind-map edits expressed as changes to the markdown source
 * (PLAN §2.3, Step 3). Every operation takes the current text and its outline,
 * and returns the new text plus one minimal TextEdit so the editor can apply it
 * as a single undo step. Only the moved/edited lines change; everything else in
 * the file stays byte-for-byte the same.
 *
 * Level rules (PRD D-5):
 * - Under a heading → a heading one level deeper (a list item if that would pass
 *   level 6). A list item dropped onto a heading whose last child is a list
 *   joins that list instead.
 * - Under or next to a list item → a list item; a moved heading's whole subtree
 *   becomes nested list items, its body indented into the item.
 * - Next to a heading → a heading at that heading's level.
 */
import { freeGroupName, GROUP_KINDS, groupsOf, withoutGroup, type GroupKind } from '../outline/groups';
import { stylesForCopy } from '../outline/links';
import { styleComment, type NodeStyle } from '../outline/nodeStyle';
import { allNodes, buildOutline, type OutlineNode, type Range } from '../outline/outline';

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

export interface TreeOpResult {
  /** The whole new document. */
  text: string;
  /** Minimal single change that turns the old text into `text`. */
  edit: TextEdit;
  /** Offset in `text` of the node to select next (pass to findNodeAtOffset on the new outline). */
  focus: number;
}

export type DropTarget = { kind: 'child' | 'before' | 'after'; targetId: string };

// ---------------------------------------------------------------------------
// Public operations
// ---------------------------------------------------------------------------

/** Changes a node's label. The virtual root (file name) cannot be renamed. */
export function renameNode(text: string, root: OutlineNode, id: string, title: string): TreeOpResult | null {
  const node = findById(root, id);
  if (!node || (node.kind === 'root' && node.depth === 0)) return null;
  const label = sanitizeTitle(title);
  if (node.labelRange) {
    // Without a name, no gap is left before the image or style comment.
    const end = label ? node.labelRange[1] : (labelTail(node)?.[0] ?? node.labelRange[1]);
    return finishLine(text, splice(text, node.labelRange[0], end, label), node);
  }
  // Empty heading ("##") or empty list item ("- "): rewrite the rest of the line after the syntax.
  const ls = lineStart(text, node.sectionRange[0]);
  const line = lineAt(text, ls);
  const syntax =
    node.kind === 'listItem' ? (LIST_LINE.exec(line)?.slice(1, 3).join('') ?? '') : (/^#{1,6}/.exec(line)?.[0] ?? '');
  // Keep the image or style comment that is the whole label ("## ![](a.png) <!-- mm:... -->").
  const tail = labelTail(node);
  const inner = partsInOrder(node)[0];
  if (node.kind === 'listItem' && !tail && inner && 'node' in inner && inner.node.sectionRange[0] < ls + line.length) {
    // Its first child is on the same line ("- - a"): that goes under the name.
    if (!label) return null;
    const { contentAt } = listInfo(text, node);
    const child = line.slice(0, contentAt).replace(/\S/g, ' ') + text.slice(ls + contentAt);
    return finish(text, join(text.slice(0, ls + contentAt) + label + '\n', child), node.sectionRange[0]);
  }
  if (node.kind === 'listItem' && !tail && inner && 'range' in inner) {
    // An item that starts with a quote, code, a table…: the name goes above that.
    if (!label) return null;
    const { contentAt } = listInfo(text, node);
    if (!line.slice(contentAt).trim()) {
      return finish(text, splice(text, ls + syntax.length, ls + line.length, ` ${label}\n`), node.sectionRange[0]);
    }
    const pad = line.slice(0, contentAt).replace(/\S/g, ' ');
    return finish(text, splice(text, ls + contentAt, ls + contentAt, `${label}\n\n${pad}`), node.sectionRange[0]);
  }
  const end = tail ? tail[0] : ls + line.length;
  const insert = ' ' + label + (tail && label ? ' ' : '');
  return finishLine(text, splice(text, ls + syntax.length, end, insert), node);
}

/** Whether a node has something its style comment can follow (not the virtual root or an empty item). */
export const canHoldStyle = (node: OutlineNode) => !!(node.labelRange || labelTail(node));

/**
 * Changes the mind-map style comments of nodes: `change` gets each node's own style and
 * returns the new one. Only the comments change; nodes that cannot hold one are skipped.
 * Returns null when nothing would change.
 */
export function changeStyles(
  text: string,
  root: OutlineNode,
  ids: string[],
  change: (style: NodeStyle, node: OutlineNode) => NodeStyle,
): TreeOpResult | null {
  const wanted = new Set(ids);
  const targets = allNodes(root).filter((n) => wanted.has(n.id) && canHoldStyle(n));
  const edits = targets.flatMap((n) => styleEdit(text, n, change(n.style ?? {}, n)) ?? []);
  if (!edits.length) return null;
  let next = text;
  for (const e of edits.sort((a, b) => b.from - a.from)) {
    const settled = settleLine(applyEdit(next, e), lineStart(next, e.from));
    next = settled.text;
  }
  return finish(text, next, targets[0].sectionRange[0]);
}

/** The edit that gives a node this style; null when it already has it. */
function styleEdit(text: string, n: OutlineNode, style: NodeStyle): TextEdit | null {
  const comment = styleComment(style);
  if (n.styleRange) {
    // Replace the comment; removing it also drops the spaces before it.
    let from = n.styleRange[0];
    if (text.slice(from, n.styleRange[1]) === comment) return null;
    if (!comment) while (from > 0 && (text[from - 1] === ' ' || text[from - 1] === '\t')) from--;
    return { from, to: n.styleRange[1], insert: comment };
  }
  if (!comment) return null;
  const at = n.images.length ? n.images[n.images.length - 1].range[1] : n.labelRange![1];
  return { from: at, to: at, insert: ' ' + comment };
}

/**
 * Puts an image at the end of a node's label, in place of the one it has; `src` null
 * removes it (PRD M-17). The virtual root has no line of its own: it gets a child
 * with the image instead.
 */
export function setNodeImage(text: string, root: OutlineNode, id: string, src: string | null): TreeOpResult | null {
  const node = findById(root, id);
  if (!node) return null;
  if (node.kind === 'root' && node.depth === 0) {
    return src === null ? null : addImageChild(text, root, id, src);
  }
  const image = src === null ? '' : imageSource(src);
  const kept = styleComment({ ...node.style, iw: undefined }); // not the old image's width
  const parts = [labelSource(text, node), image, kept].filter(Boolean).join(' ');
  const start = node.labelRange?.[0] ?? labelTail(node)?.[0];
  if (start !== undefined) {
    const end = labelTail(node)?.[1] ?? node.labelRange![1];
    const next = splice(text, start, end, parts);
    return next === text ? null : finishLine(text, next, node);
  }
  if (!image) return null;
  const named = renameNode(text, root, id, 'x');
  return chain(text, root, named, (t, o) =>
    chain(t, o, setNodeImage(t, o, id, src), (t2, o2) => renameNode(t2, o2, id, '')),
  );
}

/** Adds a child that is just an image. */
function addImageChild(text: string, root: OutlineNode, parentId: string, src: string): TreeOpResult | null {
  const parent = findById(root, parentId);
  return parent ? insertNew(text, placeAsChild(text, parent, true), imageSource(src), true) : null;
}

/** Puts images on a node: one goes into the node itself, more of them become its children. */
export function addImages(text: string, root: OutlineNode, id: string, srcs: string[]): TreeOpResult | null {
  if (srcs.length === 1) return setNodeImage(text, root, id, srcs[0]);
  let result: TreeOpResult | null = null;
  // Added as the last child each time, so the node's index path stays the same.
  for (const src of srcs) result = chain(text, root, result, (t, o) => addImageChild(t, o, id, src));
  return result;
}

/** Markdown of an image; a path with spaces or brackets needs `<…>`. */
const imageSource = (src: string) => `![](${/[\s()<>]/.test(src) ? `<${src.replace(/[<>\n]/g, '')}>` : src})`;

/** From the first image after the label to the end of the style comment; null when it has neither. */
function labelTail(node: OutlineNode): Range | null {
  const ranges = [...node.images.map((i) => i.range), ...(node.styleRange ? [node.styleRange] : [])];
  return ranges.length ? [ranges[0][0], ranges[ranges.length - 1][1]] : null;
}

/**
 * Sets (or with an empty style, removes) the look of a node — color, bold, shape —
 * optionally of its whole subtree too (PRD M-10, D-9). What else a node's comment
 * holds, such as its image width, stays.
 */
export function setNodeStyle(
  text: string,
  root: OutlineNode,
  id: string,
  style: NodeStyle,
  withDescendants = false,
): TreeOpResult | null {
  const node = findById(root, id);
  if (!node) return null;
  const { bg, bold, shape } = style;
  const ids = (withDescendants ? allNodes(node) : [node]).map((n) => n.id);
  return changeStyles(text, root, ids, (own) => ({ ...own, bg, bold, shape }));
}

/** Adds a new last child (XMind Tab). */
export function addChild(text: string, root: OutlineNode, parentId: string, title: string): TreeOpResult | null {
  const parent = findById(root, parentId);
  if (!parent) return null;
  const placement = placeAsChild(text, parent, true);
  return insertNew(text, placement, sanitizeTitle(title), true);
}

/** Adds a new sibling right after (XMind Enter) or before (Shift+Enter) a node. The root has no siblings. */
export function addSibling(
  text: string,
  root: OutlineNode,
  id: string,
  title: string,
  side: 'before' | 'after' = 'after',
): TreeOpResult | null {
  const node = findById(root, id);
  if (!node || node.kind === 'root') return null;
  return insertNew(text, placeNextTo(text, node, side), sanitizeTitle(title), side === 'after');
}

/** Puts a new node in a node's place, with that node as its only child (XMind Ctrl+Enter). */
export function addParent(text: string, root: OutlineNode, id: string, title: string): TreeOpResult | null {
  const node = findById(root, id);
  if (!node || node.kind === 'root') return null;
  if (node.style?.sum || node.style?.frame || node.style?.pos) {
    // The new node takes the old one's place: in its summary and frame, and where it was put by hand.
    const { sum, frame, pos } = node.style;
    const bare = changeStyles(text, root, [id], (s) => ({ ...s, sum: undefined, frame: undefined, pos: undefined }));
    return chain(text, root, bare, (t, o) =>
      chain(t, o, addParent(t, o, id, title), (t2, o2) =>
        changeStyles(t2, o2, [id], (s) => ({ ...s, sum, frame, pos })),
      ),
    );
  }
  const label = sanitizeTitle(title);
  const [s, e] = blockRange(text, node);
  if (node.kind === 'listItem') {
    const { indent, marker } = listInfo(text, node);
    const child = reindentListItem(text, node, indent + marker.length + 1, bulletLike(marker));
    const block = join(`${' '.repeat(indent)}${marker} ${label}\n`, child);
    const tail = text.slice(s, e).endsWith('\n') ? '\n' : '';
    return finish(text, splice(text, s, e, block + tail), s + indent);
  }
  const gap = usesBlankLinesAroundHeadings(text) ? '\n\n' : '\n';
  const block = '#'.repeat(node.depth) + ' ' + label + gap + asHeading(text, node, node.depth + 1);
  // Keep the blank lines that ended the section.
  const tail = /\s*$/.exec(text.slice(s, e))![0];
  return finish(text, splice(text, s, e, block + tail), s);
}

/** Moves a node one place up or down among its siblings (XMind Alt+↑ / Alt+↓). */
export function shiftNode(text: string, root: OutlineNode, id: string, by: -1 | 1): TreeOpResult | null {
  const parent = findParent(root, id);
  if (!parent) return null;
  const other = parent.children[parent.children.findIndex((c) => c.id === id) + by];
  return other ? moveNode(text, root, id, { kind: by < 0 ? 'before' : 'after', targetId: other.id }) : null;
}

/** Adds a copy of a node, with everything under it, right after it (XMind Ctrl+D). */
export function duplicateNode(text: string, root: OutlineNode, id: string): TreeOpResult | null {
  const node = findById(root, id);
  if (!node || node.kind === 'root') return null;
  const { source, tree } = readyToCopy(root, text, root, [id], true);
  return insertCopy(text, placeNextTo(text, node, 'after'), source, findById(tree, id)!);
}

/** Markdown of nodes with everything under them, for the clipboard. Nodes inside another listed node are not repeated. */
export function copyNodes(text: string, root: OutlineNode, ids: string[]): string {
  const listed = topmost(root, ids);
  // A summary or frame is only copied with all of its nodes.
  const partial = new Set<string>();
  for (const n of listed) {
    const siblings = findParent(root, n.id)?.children ?? [];
    for (const kind of GROUP_KINDS) {
      const name = n.style?.[kind];
      if (name && siblings.some((s) => s.style?.[kind] === name && !listed.includes(s))) partial.add(n.id + kind);
    }
  }
  if (partial.size) {
    const bare = changeStyles(text, root, ids, (style, n) =>
      GROUP_KINDS.reduce((s, kind) => (partial.has(n.id + kind) ? withoutGroup(s, kind) : s), style),
    );
    if (bare) return copyNodes(bare.text, buildOutline(bare.text, root.title), ids);
  }
  // In one common form, so that no node ends up under another when pasted.
  const mixed = new Set(listed.map((n) => n.kind === 'listItem')).size > 1;
  const level = Math.min(...listed.map((n) => n.depth));
  return listed
    .map((n) => {
      if (n.kind === 'listItem') return reindentListItem(text, n, 0, listInfo(text, n).marker);
      if (mixed) return asListItem(text, n, 0, '-');
      if (n.depth !== level) return asHeading(text, n, level);
      return text.slice(n.sectionRange[0], n.sectionRange[1]).trim();
    })
    .reduce((out, block, i, all) => {
      if (i === 0) return block;
      const lists = LIST_LINE.test(all[i - 1]) && LIST_LINE.test(block);
      return out + (lists ? '\n' : '\n\n') + block;
    }, '');
}

/**
 * Adds clipboard text as children of a node: markdown headings and lists keep their
 * structure, any other text becomes one node per line (leading tabs or spaces nest).
 * `sameDocument`: the nodes were copied or cut in this document (see stylesForCopy).
 */
export function pasteNodes(
  text: string,
  root: OutlineNode,
  parentId: string,
  clip: string,
  sameDocument = false,
): TreeOpResult | null {
  if (!findById(root, parentId) || !clip.trim()) return null;
  let source = clip.replace(/\r\n?/g, '\n');
  let tree = buildOutline(source, '');
  // Text above the first heading or list would be lost: read every line as a node instead.
  if (tree.depth === 0 && (tree.bodyRanges.length > 0 || !tree.children.length)) {
    source = blocksToItem(source, tree) ?? linesToList(source);
    tree = buildOutline(source, '');
  }
  // Pasted groups must not grow into the ones the parent has.
  const parentNode = findById(root, parentId)!;
  const tops = tree.depth === 0 ? tree.children : [tree];
  const bare = changeStyles(
    source,
    tree,
    tops.map((n) => n.id),
    (style) =>
      GROUP_KINDS.reduce(
        (s, kind) => (groupsOf(parentNode, kind).some((g) => g.name === s[kind]) ? withoutGroup(s, kind) : s),
        style,
      ),
  );
  if (bare) {
    source = bare.text;
    tree = buildOutline(source, '');
  }
  const copied = tree.depth === 0 ? tree.children : [tree];
  ({ source, tree } = readyToCopy(
    root,
    source,
    tree,
    copied.map((n) => n.id),
    sameDocument,
  ));
  let next = text;
  let focus = -1;
  for (const node of tree.depth === 0 ? tree.children : [tree]) {
    // Added as the last child each time, so the parent's index path stays the same.
    const parent = findById(next === text ? root : buildOutline(next, root.title), parentId);
    if (!parent) return null;
    const result = insertCopy(next, placeAsChild(next, parent, node.kind === 'listItem'), source, node);
    next = result.text;
    if (focus < 0) focus = result.focus;
  }
  return focus < 0 ? null : finish(text, next, focus);
}

/** The source of nodes to copy, with keys of their own and without places set by hand. */
function readyToCopy(document: OutlineNode, source: string, tree: OutlineNode, ids: string[], sameDocument: boolean) {
  const nodes = ids.map((id) => findById(tree, id)!);
  const restyle = stylesForCopy(document, nodes, sameDocument);
  const all = nodes.flatMap((n) => allNodes(n)).filter((n) => n.style);
  const result = changeStyles(
    source,
    tree,
    all.map((n) => n.id),
    (style, n) => restyle(ids.includes(n.id) ? { ...style, pos: undefined } : style, n),
  );
  return result ? { source: result.text, tree: buildOutline(result.text, tree.title) } : { source, tree };
}

/** Two operations as one edit (one undo step): `second` gets the text, outline and focus `first` leaves. */
export function chain(
  text: string,
  root: OutlineNode,
  first: TreeOpResult | null,
  second: (text: string, root: OutlineNode, focus: number) => TreeOpResult | null,
): TreeOpResult | null {
  if (!first) return second(text, root, 0);
  const result = second(first.text, buildOutline(first.text, root.title), first.focus);
  return result ? finish(text, result.text, result.focus) : first;
}

/** Removes a node with its body and all descendants. The root cannot be deleted. */
export function deleteNode(text: string, root: OutlineNode, id: string): TreeOpResult | null {
  const node = findById(root, id);
  if (!node || node.kind === 'root') return null;
  const parent = findParent(root, id)!;
  const index = parent.children.indexOf(node);
  // Focus moves to the previous sibling, else the parent; both start before the removed text.
  const focus = index > 0 ? parent.children[index - 1].sectionRange[0] : parent.sectionRange[0];
  const [s, e] = blockRange(text, node);
  return finish(text, joinAfterRemoval(text.slice(0, s), text.slice(e), node.kind === 'heading'), focus);
}

/** Removes several nodes as one edit. */
export function deleteNodes(text: string, root: OutlineNode, ids: string[]): TreeOpResult | null {
  const gone = topmost(root, ids).filter((n) => n.kind !== 'root');
  if (!gone.length) return null;
  // From the last one up, so the places of the others stay the same.
  let next = text;
  for (const node of [...gone].reverse()) {
    const [s, e] = blockRange(text, node);
    next = joinAfterRemoval(next.slice(0, s), next.slice(e), node.kind === 'heading');
  }
  return finish(text, next, deleteNode(text, root, gone[0].id)!.focus);
}

/**
 * Moves a node (with its body and subtree) next to or under another node.
 * Returns null for impossible moves (the root, onto itself or into its own subtree).
 */
export function moveNode(text: string, root: OutlineNode, id: string, target: DropTarget): TreeOpResult | null {
  return moveNodes(text, root, [id], target);
}

/**
 * Moves several nodes, in document order, as one edit. Nodes taken away from the others of
 * their summary or frame leave it; a group moved as a whole stays together.
 */
export function moveNodes(text: string, root: OutlineNode, ids: string[], target: DropTarget): TreeOpResult | null {
  const moving = topmost(root, ids).filter((n) => n.kind !== 'root' && n.id !== target.targetId);
  const targetNode = findById(root, target.targetId);
  if (!targetNode || moving.some((n) => isDescendant(n, targetNode))) return null;
  const grouped = moving.some((n) => n.style?.sum || n.style?.frame || n.style?.pos);
  if (!moving.length || (target.kind !== 'child' && targetNode.kind === 'root')) return null;
  if (moving.length === 1 && !grouped) return moveOne(text, root, moving[0].id, target);

  // Ids change with every move, so the nodes are marked for the time being.
  const marks = markNodes(text, root, [...moving.map((n) => n.id), target.targetId]);
  let { text: now, outline } = marks;
  const targetMark = moving.length;
  let last = targetMark;
  let moved = false;
  moving.forEach((_, i) => {
    const to = target.kind === 'after' ? last : targetMark;
    const node = marks.find(outline, i);
    const at = marks.find(outline, to);
    const result = node && at ? moveOne(now, outline, node.id, { kind: target.kind, targetId: at.id }) : null;
    last = i;
    if (!result) return;
    moved = true;
    now = result.text;
    outline = buildOutline(now, root.title);
  });
  if (!moved) return null;

  const membersBefore = (n: OutlineNode, kind: GroupKind) =>
    (findParent(root, n.id)?.children ?? []).filter((c) => c.style?.[kind] && c.style[kind] === n.style?.[kind]);
  const landed = moving.map((_, i) => marks.find(outline, i)!);
  if (landed.includes(undefined!)) return null;
  // Moved by hand from the place it had under its old parent: that means nothing under a new one.
  const atNewPlace = (style: NodeStyle, n: OutlineNode): NodeStyle => {
    const old = moving[landed.indexOf(n)];
    const newParent = target.kind === 'child' ? targetNode : findParent(root, targetNode.id);
    const sameParent = findParent(root, old.id) === newParent;
    return sameParent ? style : { ...style, pos: undefined };
  };
  const settled = changeStyles(
    now,
    outline,
    landed.map((n) => n.id),
    (own, n) =>
      GROUP_KINDS.reduce(
        (s, kind) => {
          const name = s[kind];
          if (!name) return s;
          const siblings = findParent(outline, n.id)!.children;
          const stayed = siblings.filter((c) => c.style?.[kind] === name && !landed.includes(c));
          const wasWhole = membersBefore(moving[landed.indexOf(n)], kind).every((m) => moving.includes(m));
          if (wasWhole && !stayed.length) return s;
          // Next to a member, directly or through others that moved along.
          const at = siblings.indexOf(n);
          for (const step of [-1, 1]) {
            for (let i = at + step; siblings[i]?.style?.[kind] === name; i += step) {
              if (stayed.includes(siblings[i])) return s;
            }
          }
          return withoutGroup(s, kind);
        },
        atNewPlace(own, n),
      ),
  );
  if (settled) {
    now = settled.text;
    outline = buildOutline(now, root.title);
  }
  const next = marks.strip(now);
  if (next === text) return null;
  // The same nodes in the same order, counted from the end: the top may be read as the root now.
  const before = allNodes(outline);
  const after = allNodes(buildOutline(next, root.title));
  const first = after[before.indexOf(marks.find(outline, 0)!) + after.length - before.length];
  return finish(text, next, first?.sectionRange[0] ?? 0);
}

/** Labels nodes in the text itself, to find them again after moves; `strip` takes the labels off. */
function markNodes(text: string, root: OutlineNode, ids: string[]) {
  // Without this a document with two `#` headings would get a new root on the way, when
  // only one of them is left at the top.
  const holdRoot = root.depth === 0 ? '<!--\uE104-->\n' : '';
  const strip = (t: string) => {
    // An item without a name that starts with a quote, code…: back onto the item's own line,
    // or it would not belong to the item any more.
    let bare = t.replace(
      /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\uE102\d+\uE103\n(?:[ \t]*\n)+([ \t]+)(?=\S)(?!(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/gm,
      (all, item, pad) => (pad.length >= item.length ? item + pad.slice(item.length) : all),
    );
    for (;;) {
      const marks = [...bare.matchAll(/ ?\uE102\d+\uE103|\uE100\d+\uE101/g)];
      const mark = marks[marks.length - 1];
      if (!mark) break;
      const end = mark.index + mark[0].length;
      // A space after it was put before the image or comment that is the whole label.
      const extra = mark[0].startsWith('\uE100') && bare[end] === ' ' ? 1 : 0;
      bare = settleLine(splice(bare, mark.index, end + extra, ''), lineStart(bare, mark.index)).text;
    }
    if (!holdRoot || !bare.startsWith(holdRoot)) return bare;
    const rest = bare.slice(holdRoot.length);
    return text.startsWith('\n') ? rest : rest.replace(/^\n+/, '');
  };
  const edits = ids.flatMap((id, i): TextEdit[] => {
    const n = findById(root, id)!;
    const at = n.labelRange?.[0] ?? labelTail(n)?.[0];
    if (at !== undefined) return [{ from: at, to: at, insert: `\uE100${i}\uE101` }];
    // An empty item: the mark needs a space before it, taken off with it.
    const edit = renameNode(text, root, id, `\uE102${i}\uE103`)?.edit;
    return edit ? [edit] : []; // (the file name node has no line and is found by its id)
  });
  let marked = text;
  for (const e of edits.sort((a, b) => b.from - a.from || b.to - a.to)) marked = applyEdit(marked, e);
  marked = holdRoot + marked;
  const outline = buildOutline(marked, root.title);
  const find = (o: OutlineNode, i: number) =>
    allNodes(o).find((n) => new RegExp(`[\uE100\uE102]${i}[\uE101\uE103]`).test(n.title)) ??
    (ids[i] === 'root' ? o : undefined);
  return { text: marked, outline, find, strip };
}

/** Gathers nodes into a summary or a frame: per parent, all siblings from the first to the last one listed. */
export function groupNodes(
  text: string,
  root: OutlineNode,
  ids: string[],
  kind: GroupKind,
  name: string,
): (TreeOpResult & { parentId: string; name: string }) | null {
  const wanted = new Set(topmost(root, ids).map((n) => n.id));
  const names = new Map<string, string>();
  let main: { parentId: string; name: string } | null = null;
  for (const parent of allNodes(root)) {
    const at = parent.children.flatMap((c, i) => (wanted.has(c.id) ? [i] : []));
    const members = at.length ? parent.children.slice(at[0], at[at.length - 1] + 1).filter(canHoldStyle) : [];
    if (!members.length) continue;
    const free = freeGroupName(parent, kind, name);
    members.forEach((m) => names.set(m.id, free));
    main ??= { parentId: parent.id, name: free };
  }
  const result = changeStyles(text, root, [...names.keys()], (style, n) => ({ ...style, [kind]: names.get(n.id) }));
  return result && main && { ...result, ...main };
}

/** Renames a summary or frame, or takes it off its nodes (`name` null). */
export function renameGroup(
  text: string,
  root: OutlineNode,
  group: { kind: GroupKind; parentId: string; name: string },
  name: string | null,
): (TreeOpResult & { name: string | null }) | null {
  const { kind } = group;
  const parent = findById(root, group.parentId);
  const members = parent?.children.filter((c) => c.style?.[kind] === group.name) ?? [];
  if (!parent || !members.length || name === group.name) return null;
  const free = name === null ? null : freeGroupName(parent, kind, name);
  const result = changeStyles(
    text,
    root,
    members.map((m) => m.id),
    (style) => ({ ...style, [kind]: free ?? undefined }),
  );
  return result && { ...result, name: free };
}

function moveOne(text: string, root: OutlineNode, id: string, target: DropTarget): TreeOpResult | null {
  const node = findById(root, id);
  const targetNode = findById(root, target.targetId);
  if (!node || !targetNode || node.kind === 'root' || node === targetNode) return null;
  if (isDescendant(node, targetNode)) return null;

  const placement =
    target.kind === 'child'
      ? placeAsChild(text, targetNode, node.kind === 'listItem')
      : targetNode.kind === 'root'
        ? null
        : placeNextTo(text, targetNode, target.kind);
  if (!placement) return null;

  const block = serialize(text, node, placement);
  const [s, e] = blockRange(text, node);
  const isHeadingBlock = node.kind === 'heading';
  const blank = usesBlankLinesAroundHeadings(text);
  let next: { text: string; pos: number };
  if (placement.at <= s) {
    const rest = joinAfterRemoval(text.slice(placement.at, s), text.slice(e), isHeadingBlock);
    next = insertBlock(text.slice(0, placement.at), block, rest, placement.as.kind, blank, placement.gap);
  } else if (placement.at >= e) {
    const head = joinAfterRemoval(text.slice(0, s), text.slice(e, placement.at), isHeadingBlock);
    next = insertBlock(head, block, text.slice(placement.at), placement.as.kind, blank, placement.gap);
  } else {
    return null; // inside its own block: rejected above, kept as a guard
  }
  if (next.text === text) return null;
  return finish(text, next.text, next.pos + leadingSpaces(block));
}

/** Applies a TextEdit to a string. */
export function applyEdit(text: string, edit: TextEdit): string {
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
}

// ---------------------------------------------------------------------------
// Placement: where a node goes and what it becomes
// ---------------------------------------------------------------------------

type As = { kind: 'heading'; level: number } | { kind: 'list'; indent: number; marker: string };
interface Placement {
  /** Insertion offset in the original text (a line start or the end of the text). */
  at: number;
  as: As;
  /** A blank line is needed before the new block. */
  gap?: boolean;
}

function placeAsChild(text: string, parent: OutlineNode, joinList: boolean): Placement {
  const last = parent.children[parent.children.length - 1];
  if (parent.kind === 'listItem') {
    if (last) {
      const info = listInfo(text, last);
      return {
        at: lineEndIncl(text, last.sectionRange[1]),
        as: { kind: 'list', indent: info.indent, marker: info.marker },
      };
    }
    const info = listInfo(text, parent);
    return {
      at: lineEndIncl(text, parent.sectionRange[1]),
      as: { kind: 'list', indent: info.contentCol, marker: bulletLike(info.marker) },
      gap: endsWithHtml(text, parent),
    };
  }
  // Root or heading.
  if (joinList && last?.kind === 'listItem') {
    const info = listInfo(text, last);
    return {
      at: lineEndIncl(text, last.sectionRange[1]),
      as: { kind: 'list', indent: info.indent, marker: info.marker },
    };
  }
  const level = parent.kind === 'root' && parent.depth === 0 ? virtualRootChildLevel(parent) : parent.depth + 1;
  const at = parent.sectionRange[1];
  const gap = endsWithHtml(text, parent);
  return level > 6
    ? { at, as: { kind: 'list', indent: 0, marker: '-' }, gap }
    : { at, as: { kind: 'heading', level }, gap };
}

/** Whether html ends a node: it goes on until a blank line, whatever comes next. */
function endsWithHtml(text: string, node: OutlineNode): boolean {
  const last = partsInOrder(node).pop();
  if (!last) return false;
  return 'range' in last ? /^\s*</.test(text.slice(...last.range)) : endsWithHtml(text, last.node);
}

function placeNextTo(text: string, target: OutlineNode, side: 'before' | 'after'): Placement {
  if (target.kind === 'listItem') {
    const info = listInfo(text, target);
    const at = side === 'before' ? lineStart(text, target.sectionRange[0]) : lineEndIncl(text, target.sectionRange[1]);
    return { at, as: { kind: 'list', indent: info.indent, marker: info.marker } };
  }
  const at = side === 'before' ? target.sectionRange[0] : target.sectionRange[1];
  return { at, as: { kind: 'heading', level: target.depth }, gap: side === 'after' && endsWithHtml(text, target) };
}

/** Level for a new top-level heading under a virtual root: match existing ones, else `##`. */
function virtualRootChildLevel(root: OutlineNode): number {
  const levels = root.children.filter((c) => c.kind === 'heading').map((c) => c.depth);
  return levels.length ? Math.min(...levels) : 2;
}

// ---------------------------------------------------------------------------
// Serialization of a moved subtree into its new form
// ---------------------------------------------------------------------------

function serialize(text: string, node: OutlineNode, placement: Placement): string {
  const as = placement.as;
  if (as.kind === 'heading') {
    if (node.kind === 'heading' && node.depth === as.level) {
      // Same form and level: copy the source exactly.
      return text.slice(node.sectionRange[0], node.sectionRange[1]).replace(/\s+$/, '');
    }
    return asHeading(text, node, as.level);
  }
  if (node.kind === 'listItem') return reindentListItem(text, node, as.indent, as.marker);
  return asListItem(text, node, as.indent, as.marker);
}

/** Node (and subtree) as a heading section at `level`. */
function asHeading(text: string, node: OutlineNode, level: number): string {
  if (level > 6) return asListItem(text, node, 0, '-');
  const out: string[] = ['#'.repeat(level) + ' ' + labelWithStyle(text, node)];
  let prevWasList = false;
  for (const part of partsInOrder(node)) {
    let chunk: string;
    let isList = false;
    if ('range' in part) {
      chunk = dedentBlock(text, part.range);
    } else if (part.node.kind === 'heading') {
      chunk = asHeading(text, part.node, level + 1);
      isList = level + 1 > 6;
    } else {
      const info = listInfo(text, part.node);
      chunk = reindentListItem(text, part.node, 0, info.marker);
      isList = true;
    }
    out.push((isList && prevWasList ? '\n' : '\n\n') + chunk);
    prevWasList = isList;
  }
  return out.join('');
}

/** Node (and subtree) as a list item at `indent` with `marker`; headings below become nested items. */
function asListItem(text: string, node: OutlineNode, indent: number, marker: string): string {
  const content = indent + marker.length + 1;
  const task = node.task === true ? '[x] ' : node.task === false ? '[ ] ' : '';
  let out = ' '.repeat(indent) + marker + ' ' + task + labelWithStyle(text, node);
  let prevWasBody = false;
  const parts = partsInOrder(node);
  const first = parts[0];
  if (first && 'range' in first && !task && !labelWithStyle(text, node)) {
    // Without a name the body must start on the item's line to belong to it.
    out += indentLines(dedentBlock(text, first.range), content).trimStart();
    prevWasBody = true;
    parts.shift();
  }
  for (const part of parts) {
    if ('range' in part) {
      out += '\n\n' + indentLines(dedentBlock(text, part.range), content);
      prevWasBody = true;
    } else {
      const child =
        part.node.kind === 'listItem'
          ? reindentListItem(text, part.node, content, listInfo(text, part.node).marker)
          : asListItem(text, part.node, content, '-');
      out = join(out + (prevWasBody ? '\n\n' : '\n'), child);
      prevWasBody = false;
    }
  }
  return out;
}

/**
 * Moves a list item's raw lines to a new indent/marker. Nested lines shift by
 * the change in content column, so nested lists and bodies keep their shape.
 */
function reindentListItem(text: string, node: OutlineNode, indent: number, marker: string): string {
  const [s, e] = blockRange(text, node);
  const lines = text.slice(s, e).replace(/\n$/, '').split('\n');
  const from = listInfo(text, node);
  const to = indent + marker.length + 1;
  const same = to === from.contentCol && indent === from.indent && marker === from.marker;
  const first = same ? lines[0] : ' '.repeat(indent) + marker + ' ' + from.content;
  const rest = same ? lines.slice(1).map((l) => (l.trim() ? l : '')) : shiftLines(lines.slice(1), from.contentCol, to);
  return [first.replace(/\s+$/, ''), ...rest].join('\n');
}

/** Column after leading spaces and tabs (a tab goes on to the next multiple of 4). */
function columnAfter(space: string, from = 0): number {
  let col = from;
  for (const c of space) col += c === '\t' ? 4 - (col % 4) : 1;
  return col;
}

/** Moves lines from one column to another; tabs before the text become spaces, except inside code. */
function shiftLines(lines: string[], from: number, to: number): string[] {
  let fence = '';
  return lines.map((line) => {
    if (!line.trim()) return '';
    const space = /^[ \t]*/.exec(line)![0];
    const rest = line.slice(space.length);
    const inCode = !!fence;
    const mark = /^(```+|~~~+)/.exec(rest)?.[1];
    if (!fence && mark) fence = mark;
    else if (mark?.startsWith(fence) && !rest.slice(mark.length).trim()) fence = '';
    if (inCode && space.includes('\t')) {
      // Take off only the indentation of the item: the tabs after it are the code's own.
      let i = 0;
      let col = 0;
      while (i < space.length && col < from) col = columnAfter(space[i++], col);
      return ' '.repeat(to + Math.max(0, col - from)) + line.slice(i);
    }
    return ' '.repeat(Math.max(0, columnAfter(space) + Math.max(to - from, -from))) + rest;
  });
}

type Part = { range: Range } | { node: OutlineNode };

/** Body blocks and children in source order (bodies may sit between nested lists). */
function partsInOrder(node: OutlineNode): Part[] {
  const parts: Array<Part & { start: number }> = [
    ...node.bodyRanges.map((range) => ({ range, start: range[0] })),
    ...node.children.map((child) => ({ node: child, start: child.sectionRange[0] })),
  ];
  return parts.sort((a, b) => a.start - b.start);
}

/** The label's markdown source on one line (keeps inline formatting such as **bold**). */
function labelSource(text: string, node: OutlineNode): string {
  if (!node.labelRange) return '';
  return text
    .slice(node.labelRange[0], node.labelRange[1])
    .split('\n')
    .map((l) => l.trim())
    .join(' ');
}

/** The label plus its images and style comment, if any (kept when a node changes form). */
function labelWithStyle(text: string, node: OutlineNode): string {
  const tail = labelTail(node);
  return [labelSource(text, node), tail ? text.slice(tail[0], tail[1]).replace(/\s*\n\s*/g, ' ') : '']
    .filter(Boolean)
    .join(' ');
}

/** A body block's source with its own indentation removed. */
function dedentBlock(text: string, [start, end]: Range): string {
  const before = text.slice(lineStart(text, start), start);
  const marker = LIST_LINE.exec(before);
  const col = marker
    ? columnAfter(marker[3], columnAfter(marker[1]) + marker[2].length)
    : columnAfter(before.replace(/\S/g, ' '));
  const [first, ...rest] = text.slice(start, end).split('\n');
  // With its first line, so that a code fence is seen.
  return [first, ...shiftLines([first, ...rest], col, 0).slice(1)].join('\n');
}

const indentLines = (block: string, n: number) =>
  block
    .split('\n')
    .map((line) => (line.trim() ? ' '.repeat(n) + line : ''))
    .join('\n');

// ---------------------------------------------------------------------------
// Inserting and removing blocks with sensible blank lines
// ---------------------------------------------------------------------------

function insertNew(text: string, placement: Placement, label: string, bumpOrdered: boolean): TreeOpResult {
  const as = placement.as;
  const block =
    as.kind === 'heading'
      ? '#'.repeat(as.level) + ' ' + label
      : ' '.repeat(as.indent) + (bumpOrdered ? nextMarker(as.marker) : as.marker) + ' ' + label;
  const next = insertBlock(
    text.slice(0, placement.at),
    block,
    text.slice(placement.at),
    as.kind,
    usesBlankLinesAroundHeadings(text),
    placement.gap,
  );
  return finish(text, next.text, next.pos + leadingSpaces(block));
}

/** Inserts a copy of `node` (read from `source`) with everything under it. */
function insertCopy(text: string, placement: Placement, source: string, node: OutlineNode): TreeOpResult {
  const block = serialize(source, node, placement);
  const next = insertBlock(
    text.slice(0, placement.at),
    block,
    text.slice(placement.at),
    placement.as.kind,
    usesBlankLinesAroundHeadings(text),
    placement.gap,
  );
  return finish(text, next.text, next.pos + leadingSpaces(block));
}

/**
 * Text with code, a table or html above any heading or list, as one item: its first line is
 * the name and the rest the body. Null when there is no such block (each line becomes a node then).
 */
function blocksToItem(source: string, tree: OutlineNode): string | null {
  const start = tree.children[0] ? lineStart(source, tree.children[0].sectionRange[0]) : source.length;
  const above = source.slice(0, start);
  if (!/^\s*(```|~~~|<[a-z!/]|\|.*\|\s*$)/im.test(above)) return null;
  const lines = above
    .replace(/^\s*\n/, '')
    .trimEnd()
    .split('\n');
  const named = !/^\s*(```|~~~|<|\||>|#)/.test(lines[0]);
  const label = named ? sanitizeTitle(lines.shift()!) : '';
  const body = indentLines(lines.join('\n').replace(/^\n+/, ''), 2);
  const item = named ? `- ${label}${body ? '\n\n' + body : ''}` : '- ' + body.trimStart();
  const result = `${item}\n\n${source.slice(start)}`;
  return buildOutline(result, '').depth === 0 ? result : null;
}

/** Plain lines as a nested list: indentation gives the level, list and heading marks are dropped. */
function linesToList(source: string): string {
  const open: number[] = [];
  return source
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const width = /^\s*/.exec(line)![0].replace(/\t/g, '    ').length;
      while (open.length && open[open.length - 1] >= width) open.pop();
      open.push(width);
      const label = line.trim().replace(/^(?:[-*+•]|\d{1,9}[.)]|#{1,6})\s+/, '');
      return '  '.repeat(open.length - 1) + '- ' + sanitizeTitle(label);
    })
    .join('\n');
}

/**
 * Puts `block` between `left` and `right`.
 * Headings get a blank line on both sides; list lines join the surrounding list directly.
 */
function insertBlock(
  left: string,
  block: string,
  right: string,
  kind: 'heading' | 'list',
  blankAroundHeadings: boolean,
  gap = false,
): { text: string; pos: number } {
  if (kind === 'heading') {
    // Follow the document's style: blank lines around headings only if it already uses them
    // (always after a paragraph, so the heading does not look glued to it).
    let pre = left;
    if (pre && !pre.endsWith('\n')) pre += '\n';
    const prevLine = lastLine(pre);
    const wantBlank = blankAroundHeadings || (prevLine.trim() !== '' && !/^#{1,6}(\s|$)/.test(prevLine));
    if (pre && (wantBlank || (gap && prevLine.trim())) && !pre.endsWith('\n\n')) pre += '\n';
    const r = right.replace(/^\n+/, '');
    const sep = blankAroundHeadings || (r && !/^#{1,6}(\s|$)/.test(r)) ? '\n\n' : '\n';
    return { text: pre + block + (r ? sep + r : '\n'), pos: pre.length };
  }
  let pre = left;
  if (pre && !pre.endsWith('\n')) pre += '\n';
  const prevLine = lastLine(pre);
  // After a paragraph, a list needs a blank line to start.
  if (prevLine.trim() && !LIST_LINE.test(prevLine) && !/^\s/.test(prevLine) && !/^#{1,6}(\s|$)/.test(prevLine)) {
    pre += '\n';
  } else if (gap && prevLine.trim()) pre += '\n';
  let post = right;
  const nextLine = lineAt(post, 0);
  // Before a paragraph, end the list with a blank line (otherwise it would continue the item).
  if (
    post &&
    nextLine.trim() &&
    !LIST_LINE.test(nextLine) &&
    !/^\s/.test(nextLine) &&
    !/^#{1,6}(\s|$)/.test(nextLine)
  ) {
    post = '\n' + post;
  }
  pre = join(pre, block).slice(0, -block.length || undefined);
  return { text: join(pre + block + '\n', post), pos: pre.length };
}

/**
 * Puts two pieces together so that a list item at the start of `right` stays one. Under a
 * line of text markdown reads only items with content, and numbers only from 1; and an item
 * without a name must have its content directly under it.
 */
function join(left: string, right: string): string {
  if (!left.endsWith('\n')) return left + right;
  const tight = left.replace(/\n+$/, '\n');
  const next = /^\n*([^\n]*)/.exec(right)![1];
  const space = columnAfter(/^[ \t]*/.exec(next)![0]);
  const empty = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]*$/.exec(lastLine(tight));
  if (empty) {
    const inside = next.trim() && space > columnAfter(empty[1]) + empty[2].length;
    return inside ? tight + right.replace(/^\n+/, '') : left + right;
  }
  const above = lastLine(left);
  const item = LIST_LINE.exec(above);
  const weak =
    !right.startsWith('\n') && /^\s*([-*+][ \t]*$|\d{1,9}[.)][ \t]*$|(?!0*1[.)])\d{1,9}[.)][ \t])/.test(next);
  if (!weak || !above.trim() || /^\s*#{1,6}(\s|$)/.test(above)) return left + right;
  const col = item ? columnAfter(item[1]) + item[2].length + 1 : columnAfter(/^[ \t]*/.exec(above)![0]);
  return space >= col ? left + '\n' + right : left + right;
}

/** Checks both ends of a changed list line (see `join`); `at` is where the line starts, before and after. */
function settleLine(text: string, at: number): { text: string; at: number } {
  if (!LIST_LINE.test(lineAt(text, at))) return { text, at };
  const end = lineEndIncl(text, at + lineAt(text, at).length + 1);
  const line = text.slice(at, end);
  let rest = text.slice(end);
  const next = lineAt(rest, 0);
  // An item that had no name does not take the text below it into its new one.
  if (
    !LIST_LINE.exec(line.trimEnd())?.[0].length ||
    LIST_LINE.exec(line.trimEnd())![0].length < line.trimEnd().length
  ) {
    if (next.trim() && !/^\s/.test(next) && !LIST_LINE.test(next) && !/^#{1,6}(\s|$)/.test(next)) rest = '\n' + rest;
  }
  const head = join(text.slice(0, at), line);
  return { text: join(head, rest), at: head.length - line.length };
}

/** The result of an operation that changed only the line of `node`. */
function finishLine(oldText: string, newText: string, node: OutlineNode): TreeOpResult {
  const at = lineStart(oldText, node.sectionRange[0]);
  if (node.kind !== 'listItem') return finish(oldText, newText, node.sectionRange[0]);
  const settled = settleLine(newText, at);
  return finish(oldText, settled.text, node.sectionRange[0] + settled.at - at);
}

/**
 * Joins the text around a removed block, leaving the surrounding spacing as it was.
 * Only a removal at the very end trims the leftover blank lines to one newline.
 */
function joinAfterRemoval(left: string, right: string, heading: boolean): string {
  if (heading) {
    if (!right.trim()) return left.replace(/\n+$/, left.trim() ? '\n' : '');
    return left + right;
  }
  if (/\n\n$/.test(left) && right.startsWith('\n')) return left + right.replace(/^\n+/, '');
  return join(left, right);
}

/** Whether the document separates headings from the previous block with a blank line. */
const usesBlankLinesAroundHeadings = (text: string) => /\n\n#{1,6}[ \t]/.test(text);

/** Source range of a node's whole block: heading sections as-is, list items as full lines. */
function blockRange(text: string, node: OutlineNode): Range {
  if (node.kind === 'listItem') {
    return [lineStart(text, node.sectionRange[0]), lineEndIncl(text, node.sectionRange[1])];
  }
  return node.sectionRange;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const LIST_LINE = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)/;

interface ListInfo {
  indent: number;
  marker: string;
  /** Column where the item's content starts. */
  contentCol: number;
  /** The same as a place in the line (a tab is one character but several columns). */
  contentAt: number;
  /** The rest of the item's first line. */
  content: string;
}

function listInfo(text: string, node: OutlineNode): ListInfo {
  const line = lineAt(text, lineStart(text, node.sectionRange[0]));
  const m = LIST_LINE.exec(line);
  if (!m) return { indent: 0, marker: '-', contentCol: 2, contentAt: 2, content: line.slice(2) };
  const indent = columnAfter(m[1]);
  const marker = m[2];
  // "-   text" with 5+ spaces means an indented code block in the content; CommonMark then uses 1 space.
  const after = columnAfter(m[3], indent + marker.length);
  const spaces = after - indent - marker.length;
  const one = spaces === 0 || spaces > 4;
  return {
    indent,
    marker,
    contentCol: one ? indent + marker.length + 1 : after,
    contentAt: one ? m[1].length + marker.length + 1 : m[0].length,
    content: (one ? ' '.repeat(Math.max(0, spaces - 1)) : '') + line.slice(m[0].length),
  };
}

const bulletLike = (marker: string) => (/^[-*+]$/.test(marker) ? marker : '-');

function nextMarker(marker: string): string {
  const m = /^(\d+)([.)])$/.exec(marker);
  return m ? `${Number(m[1]) + 1}${m[2]}` : marker;
}

function sanitizeTitle(title: string): string {
  const one = title
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<!\\)<!--/g, '\\<!--') // would hide the style comment after it
    .replace(/(^|\s)(#+)$/, '$1\\$2'); // read as the end of a heading
  // A label starting like block syntax would turn into a heading/list/quote/code: escape it.
  return BLOCK_START.test(one) ? '\\' + one : one;
}

const BLOCK_START = new RegExp(
  [
    '^(#{1,6}|[>+*-]|\\d{1,9}[.)])(\\s|$)',
    '^>',
    '^(```|~~~)',
    '^([-*_])( ?\\4){2,}$',
    '^\\[[^\\]]+\\]:',
    '^<[?!]',
    '^</?[a-z][^<>]*>$',
    '^</?(address|article|aside|base|blockquote|body|center|col|dd|details|dialog|div|dl|dt|fieldset|figure|footer|form|h[1-6]|head|header|hr|html|iframe|li|link|main|menu|nav|ol|optgroup|option|p|pre|script|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)(\\s|/?>|$)',
  ].join('|'),
  'i',
);

function finish(oldText: string, newText: string, focus: number): TreeOpResult {
  return { text: newText, edit: minimalEdit(oldText, newText), focus };
}

/** Smallest single replacement turning `a` into `b` (common prefix/suffix trimmed). */
export function minimalEdit(a: string, b: string): TextEdit {
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

const splice = (text: string, from: number, to: number, insert: string) =>
  text.slice(0, from) + insert + text.slice(to);

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1;
}

/** Offset just after the newline that ends the line containing `offset - 1` (or the text end). */
function lineEndIncl(text: string, offset: number): number {
  const nl = text.indexOf('\n', Math.max(0, offset - 1));
  return nl < 0 ? text.length : nl + 1;
}

function lineAt(text: string, start: number): string {
  const nl = text.indexOf('\n', start);
  return text.slice(start, nl < 0 ? text.length : nl);
}

function lastLine(text: string): string {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  return body.slice(body.lastIndexOf('\n') + 1);
}

const leadingSpaces = (block: string) => block.length - block.trimStart().length;

function findById(root: OutlineNode, id: string): OutlineNode | undefined {
  return allNodes(root).find((n) => n.id === id);
}

function findParent(root: OutlineNode, id: string): OutlineNode | undefined {
  return allNodes(root).find((n) => n.children.some((c) => c.id === id));
}

/** The listed nodes in document order, without those inside another listed one. */
export function topmost(root: OutlineNode, ids: string[]): OutlineNode[] {
  // Drawn over the root too, a selection still means the nodes.
  const wanted = new Set(ids.length > 1 ? ids.filter((id) => id !== root.id) : ids);
  const walk = (n: OutlineNode): OutlineNode[] => (wanted.has(n.id) ? [n] : n.children.flatMap(walk));
  return walk(root);
}

function isDescendant(ancestor: OutlineNode, node: OutlineNode): boolean {
  return ancestor.children.some((c) => c === node || isDescendant(c, node));
}
