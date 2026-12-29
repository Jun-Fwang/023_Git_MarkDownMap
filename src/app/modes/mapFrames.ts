import type MindMap from 'simple-mind-map';
import type { MindMapNodeInstance } from 'simple-mind-map';
import { groupId, type Group } from '../../core/outline/groups';
import { FRAME_PAD } from './mapLayout';

/** Frames around neighbouring nodes (PRD M-18), drawn behind the map's own nodes and lines. */

const SVG = 'http://www.w3.org/2000/svg';
const LABEL_HEIGHT = 18;

export interface FrameActions {
  onSelect: (id: string) => void;
  onRename: (id: string) => void;
  onMenu: (id: string, e: MouseEvent) => void;
}

interface TreeNode extends MindMapNodeInstance {
  children: TreeNode[];
}

interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** Draws every frame anew at the nodes' current places. Call after the map was drawn. */
export function drawFrames(map: MindMap, activeId: string | null, actions: FrameActions) {
  const canvas = map.draw.node;
  canvas.querySelector(':scope > .mm-frames')?.remove();
  const layer = el('g', { class: 'mm-frames' });
  const layout = map.renderer.layout as {
    getChildrenBoundaries(node: TreeNode, dir: 'h', first: number, last: number): Bounds;
  };
  const walk = (node: TreeNode) => {
    if (node.getData('expand') === false) return;
    for (const frame of (node.getData('frames') as Group[] | undefined) ?? []) {
      layer.append(
        createFrame(frame, layout.getChildrenBoundaries(node, 'h', frame.first, frame.last), activeId, actions),
      );
    }
    node.children.forEach(walk);
  };
  if (map.renderer.root) walk(map.renderer.root as TreeNode);
  if (layer.childNodes.length) canvas.prepend(layer);
}

function createFrame(frame: Group, box: Bounds, activeId: string | null, actions: FrameActions) {
  const id = groupId(frame);
  const g = el('g', { class: 'mm-frame' + (id === activeId ? ' active' : '') });
  g.dataset.group = id;
  const x = box.left - FRAME_PAD.x;
  const y = box.top - FRAME_PAD.top;
  const width = box.right - box.left + 2 * FRAME_PAD.x;
  const height = box.bottom - box.top + FRAME_PAD.top + FRAME_PAD.bottom;
  const holder = el('foreignObject', { x: x + 6, y: y + 3, width: Math.max(20, width - 12), height: LABEL_HEIGHT });
  const label = document.createElement('div');
  label.className = 'mm-frame-label';
  label.textContent = frame.name;
  label.title = `${frame.name} — 더블클릭: 이름 바꾸기 · Delete: 테두리 풀기`;
  holder.append(label);
  g.append(el('rect', { x, y, width, height, rx: 8 }), holder);
  // Not the start of a selection box or a click on empty canvas.
  g.addEventListener('mousedown', (e) => e.button === 0 && e.stopPropagation());
  g.addEventListener('click', (e) => {
    e.stopPropagation();
    actions.onSelect(id);
  });
  g.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    actions.onRename(id);
  });
  g.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    actions.onSelect(id);
    actions.onMenu(id, e);
  });
  return g;
}

/** Marks the selected frame without drawing the others again. */
export function markFrame(map: MindMap, activeId: string | null) {
  for (const g of map.draw.node.querySelectorAll<SVGGElement>('.mm-frame')) {
    g.classList.toggle('active', g.dataset.group === activeId);
  }
}
