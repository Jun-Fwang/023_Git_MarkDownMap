import type { MindMapNodeInstance } from 'simple-mind-map';
import LogicalStructure from 'simple-mind-map/src/layouts/LogicalStructure.js';
import MindMapLayout from 'simple-mind-map/src/layouts/MindMap.js';
import type { Group } from '../../core/outline/groups';

/**
 * Adjustments to the library's layouts, made once on their prototypes:
 * - room around framed nodes, which the library does not know about (PRD M-18);
 * - a summary of first-level nodes on the left of the map is drawn on the left.
 */

/** Space between framed nodes and their frame; the label is inside, at the top. */
export const FRAME_PAD = { x: 10, top: 24, bottom: 10 };
/** Kept free outside the frame. */
const FRAME_GAP = 6;

interface LayoutNode extends MindMapNodeInstance {
  dir?: string;
  top: number;
  isRoot: boolean;
  parent: LayoutNode | null;
  children: LayoutNode[];
}

interface Layout {
  root: LayoutNode;
  adjustTopValue(): void;
  updateChildren(children: LayoutNode[], prop: 'top', offset: number): void;
  updateBrothers(node: LayoutNode, ...add: number[]): void;
  renderGeneralization(list: { node: LayoutNode; range?: [number, number] }[]): void;
}

/** Moves the children of `node` on one side apart; returns the height added. */
function makeRoom(layout: Layout, node: LayoutNode, frames: Group[], side: LayoutNode[]): number {
  let added = 0;
  const offsets = side.map((child) => {
    const i = node.children.indexOf(child);
    added += frames.filter((f) => f.first === i).length * (FRAME_PAD.top + FRAME_GAP);
    const offset = added;
    added += frames.filter((f) => f.last === i).length * (FRAME_PAD.bottom + FRAME_GAP);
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
      node.children.forEach(walk);
      const frames = node.getData('frames') as Group[] | undefined;
      if (!frames?.length || node.getData('expand') === false) return;
      if (twoSided) {
        const left = makeRoom(
          this,
          node,
          frames,
          node.children.filter((c) => c.dir === 'left'),
        );
        const right = makeRoom(
          this,
          node,
          frames,
          node.children.filter((c) => c.dir !== 'left'),
        );
        this.updateBrothers(node, left / 2, right / 2);
      } else {
        this.updateBrothers(node, makeRoom(this, node, frames, node.children) / 2);
      }
    };
    walk(this.root);
  };
}

patch(LogicalStructure.prototype as Layout, false);
patch(MindMapLayout.prototype as Layout, true);

const mindMap = MindMapLayout.prototype as Layout;
const renderGeneralization = mindMap.renderGeneralization;
mindMap.renderGeneralization = function (list) {
  // The library takes the side from the parent; the root has none.
  const sided = list.map((item) => {
    const dir = item.range && item.node.isRoot ? item.node.children[item.range[0]]?.dir : undefined;
    return dir ? Object.create(item, { node: { value: Object.create(item.node, { dir: { value: dir } }) } }) : item;
  });
  renderGeneralization.call(this, sided);
};
