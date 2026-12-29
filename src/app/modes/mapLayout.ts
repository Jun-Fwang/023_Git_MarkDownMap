import type { MindMapNodeInstance } from 'simple-mind-map';
import CatalogOrganization from 'simple-mind-map/src/layouts/CatalogOrganization.js';
import LogicalStructure from 'simple-mind-map/src/layouts/LogicalStructure.js';
import MindMapLayout from 'simple-mind-map/src/layouts/MindMap.js';
import OrganizationStructure from 'simple-mind-map/src/layouts/OrganizationStructure.js';
import type { Group } from '../../core/outline/groups';
import type { Offset } from '../../core/outline/nodeStyle';

/**
 * Room for summaries and frames (PRD M-18). The library places a summary beside the plain
 * boxes of its nodes: it does not count the summaries further in, knows nothing of frames,
 * and draws every summary of first-level nodes on the right. So the two layouts that grow
 * sideways get their own measuring here, made once on their prototypes.
 */

/** Space between framed nodes and their frame; the label is inside, at the top. */
const FRAME_PAD = { x: 10, top: 24, bottom: 10 };
/** Kept free outside a frame, and above and below a summary. */
const GAP = 6;
/** Distance from the nodes to a summary's bracket, and from there to its node. */
const BRACKET = 14;
const TO_SUMMARY = 18;

export interface LayoutNode extends MindMapNodeInstance {
  dir?: string;
  left: number;
  top: number;
  width: number;
  height: number;
  isRoot: boolean;
  parent: LayoutNode | null;
  children: LayoutNode[];
}

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Summary {
  node: LayoutNode;
  range?: [number, number];
  generalizationLine: { plot(path: string): void };
  generalizationNode: LayoutNode;
}

interface Layout {
  doLayout(callback: (root: LayoutNode) => void): void;
  root: LayoutNode;
  adjustTopValue(): void;
  updateChildren(children: LayoutNode[], prop: 'top', offset: number): void;
  updateBrothers(node: LayoutNode, ...add: number[]): void;
  renderGeneralization(list: Summary[]): void;
}

interface Span {
  frame: boolean;
  first: number;
  last: number;
  /** The summary's own node. */
  summary?: LayoutNode;
}

const boxOf = (n: LayoutNode): Box => ({ left: n.left, right: n.left + n.width, top: n.top, bottom: n.top + n.height });

const union = (boxes: Box[]): Box => ({
  left: Math.min(...boxes.map((b) => b.left)),
  right: Math.max(...boxes.map((b) => b.right)),
  top: Math.min(...boxes.map((b) => b.top)),
  bottom: Math.max(...boxes.map((b) => b.bottom)),
});

/** The groups among a node's children, inner ones first; around the same nodes the frame is the inner one. */
function spansOf(node: LayoutNode): Span[] {
  const frames = (node.getData('frames') as Group[] | undefined) ?? [];
  const summaries = (node.getData('generalization') as { range?: [number, number] }[] | undefined) ?? [];
  const spans: Span[] = frames.map(({ first, last }) => ({ frame: true, first, last }));
  summaries.forEach(({ range }, i) => {
    const own = node._generalizationList?.[i]?.generalizationNode as LayoutNode | null | undefined;
    if (range && own) spans.push({ frame: false, first: range[0], last: range[1], summary: own });
  });
  return spans.sort((a, b) => a.last - a.first - (b.last - b.first) || Number(b.frame) - Number(a.frame));
}

/** The nodes a summary's bracket spans, up to the edge the bracket stands at. */
function bracketBox(inner: Box, crossing: Box[], left: boolean): Box {
  if (left) return { ...inner, left: Math.min(inner.left, ...crossing.map((b) => b.left)) };
  return { ...inner, right: Math.max(inner.right, ...crossing.map((b) => b.right)) };
}

/**
 * Boxes of the groups among a node's children, each around everything further in.
 * `placed`: the summaries stand where they will stay (layouts the library measures itself).
 */
function measure(node: LayoutNode, placed: boolean): { span: Span; box: Box; bracket?: Box }[] {
  const done: { span: Span; box: Box; bracket?: Box }[] = [];
  const spans = spansOf(node);
  if (!spans.length) return done;
  const areas = node.children.map((c) => areaOf(c, placed));
  for (const span of spans) {
    const within = done.filter((d) => d.span.first >= span.first && d.span.last <= span.last);
    const inner = union([...areas.slice(span.first, span.last + 1), ...within.map((d) => d.box)]);
    if (!span.summary) {
      const { left, right, top, bottom } = inner;
      const { x } = FRAME_PAD;
      done.push({
        span,
        box: { left: left - x, right: right + x, top: top - FRAME_PAD.top, bottom: bottom + FRAME_PAD.bottom },
      });
    } else if (placed) {
      done.push({ span, box: union([inner, boxOf(span.summary)]) });
    } else {
      const left = node.children[span.first].dir === 'left';
      const crossing = done.filter((d) => d.span.first <= span.last && d.span.last >= span.first).map((d) => d.box);
      const bracket = bracketBox(inner, crossing, left);
      const reach = BRACKET + TO_SUMMARY + span.summary.width;
      const middle = (inner.top + inner.bottom) / 2;
      const half = span.summary.height / 2;
      done.push({
        span,
        bracket,
        box: {
          left: left ? bracket.left - reach : inner.left,
          right: left ? inner.right : bracket.right + reach,
          top: Math.min(inner.top, middle - half),
          bottom: Math.max(inner.bottom, middle + half),
        },
      });
    }
  }
  return done;
}

/** A node with everything that hangs on it. */
function areaOf(node: LayoutNode, placed: boolean): Box {
  if (node.getData('expand') === false || !node.children.length) return boxOf(node);
  return union([
    boxOf(node),
    ...node.children.map((c) => areaOf(c, placed)),
    ...measure(node, placed).map((m) => m.box),
  ]);
}

/** The boxes of the frames among a node's children, in the order of its `frames` data. */
export function frameBoxes(layout: unknown, node: LayoutNode): { frame: Group; box: Box }[] {
  const frames = (node.getData('frames') as Group[] | undefined) ?? [];
  if (!frames.length) return [];
  const placed = !(layout instanceof (MindMapLayout as never) || layout instanceof (LogicalStructure as never));
  const measured = measure(node, placed).filter((m) => m.span.frame);
  return frames.map((frame) => {
    const i = measured.findIndex((m) => m.span.first === frame.first && m.span.last === frame.last);
    const { box } = measured.splice(i, 1)[0];
    // Wide enough for its label, on the side away from the root.
    const more = labelWidth(frame.name) - (box.right - box.left);
    if (more > 0 && node.children[frame.first].dir === 'left') box.left -= more;
    else if (more > 0) box.right += more;
    return { frame, box };
  });
}

/** About the width a frame's label takes, up to a limit. */
const labelWidth = (name: string) =>
  Math.min(220, 28 + [...name].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 12 : 7), 0));

/** Moves the children of `node` on one side apart; returns the height added. */
function makeRoom(layout: Layout, node: LayoutNode, side: LayoutNode[]): number {
  const above = new Map<number, number>();
  const below = new Map<number, number>();
  const add = (map: Map<number, number>, i: number, by: number) => map.set(i, (map.get(i) ?? 0) + by);
  for (const { span, box, bracket } of measure(node, false)) {
    if (span.frame) {
      add(above, span.first, FRAME_PAD.top + GAP);
      add(below, span.last, FRAME_PAD.bottom + GAP);
    } else if (box.top < bracket!.top) {
      // A summary taller than its nodes.
      add(above, span.first, bracket!.top - box.top + GAP);
      add(below, span.last, box.bottom - bracket!.bottom + GAP);
    }
  }
  let added = 0;
  const offsets = side.map((child) => {
    const i = node.children.indexOf(child);
    added += above.get(i) ?? 0;
    const offset = added;
    added += below.get(i) ?? 0;
    return offset;
  });
  if (added) {
    side.forEach((child, k) => {
      const by = offsets[k] - added / 2;
      child.top += by;
      layout.updateChildren(child.children, 'top', by);
    });
  }
  return added;
}

function patch(proto: Layout, twoSided: boolean) {
  const adjustTopValue = proto.adjustTopValue;
  proto.adjustTopValue = function (this: Layout) {
    adjustTopValue.call(this);
    const walk = (node: LayoutNode) => {
      if (node.getData('expand') === false) return;
      node.children.forEach(walk);
      if (!spansOf(node).length) return;
      const left = twoSided ? node.children.filter((c) => c.dir === 'left') : [];
      const right = twoSided ? node.children.filter((c) => c.dir !== 'left') : node.children;
      const add = [makeRoom(this, node, right) / 2];
      if (twoSided) add.unshift(makeRoom(this, node, left) / 2);
      this.updateBrothers(node, ...add);
    };
    walk(this.root);
  };

  proto.renderGeneralization = function (list) {
    if (!list.length) return;
    const measured = measure(list[0].node, false);
    for (const item of list) {
      const bracket = measured.find((m) => m.span.summary === item.generalizationNode)?.bracket;
      if (!bracket || !item.range) continue;
      const left = item.node.children[item.range[0]].dir === 'left';
      const out = left ? -1 : 1;
      const x = (left ? bracket.left : bracket.right) + out * BRACKET;
      const middle = (bracket.top + bracket.bottom) / 2;
      item.generalizationLine.plot(`M ${x},${bracket.top} Q ${x + out * 20},${middle} ${x},${bracket.bottom}`);
      const own = item.generalizationNode;
      own.left = x + out * TO_SUMMARY - (left ? own.width : 0);
      own.top = middle - own.height / 2;
    }
  };
}

patch(LogicalStructure.prototype as Layout, false);
patch(MindMapLayout.prototype as Layout, true);

// In the list layout nodes stand close below each other: frames get their room there too.
const list = CatalogOrganization.prototype as Layout;
const doListLayout = list.doLayout;
list.doLayout = function (callback) {
  doListLayout.call(this, (root) => {
    if (root) makeRoomInList(root);
    callback(root);
  });
};

/** Moves what is below frames down; returns the height added. */
function makeRoomInList(node: LayoutNode): number {
  if (node.getData('expand') === false) return 0;
  const frames = (node.getData('frames') as Group[] | undefined) ?? [];
  let added = 0;
  node.children.forEach((child, i) => {
    // First-level nodes stand side by side.
    if (!node.isRoot) {
      added += frames.filter((f) => f.first === i).length * (FRAME_PAD.top + GAP);
      moveDown(child, added);
    }
    added += makeRoomInList(child);
    if (!node.isRoot) added += frames.filter((f) => f.last === i).length * (FRAME_PAD.bottom + GAP);
  });
  return added;
}

function moveDown(node: LayoutNode, by: number) {
  if (!by) return;
  node.top += by;
  node.children.forEach((c) => moveDown(c, by));
}

// ----- places set by hand (PRD M-15) ----------------------------------------------------------

function move(node: LayoutNode, [x, y]: Offset) {
  node.left += x;
  node.top += y;
  node.children.forEach((c) => move(c, [x, y]));
}

function moveByHand(node: LayoutNode) {
  for (const child of node.children) {
    const by = child.getData('offset') as Offset | undefined;
    if (by) move(child, by);
    moveByHand(child);
  }
}

/** Nodes moved by hand stand that far from where the layout has just put them, with all under them. */
for (const proto of [LogicalStructure, MindMapLayout, OrganizationStructure, CatalogOrganization].map(
  (l) => l.prototype as Layout,
)) {
  const doLayout = proto.doLayout;
  proto.doLayout = function (callback) {
    doLayout.call(this, (root) => {
      if (root) moveByHand(root);
      callback(root);
    });
  };
}
