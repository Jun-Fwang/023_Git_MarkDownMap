import type MindMap from 'simple-mind-map';
import { linkId, type Link } from '../../core/outline/links';
import type { FrameActions } from './mapFrames';
import type { LayoutNode } from './mapLayout';

/** Relationship lines between nodes (PRD M-20), drawn over the map's own lines. */

const SVG = 'http://www.w3.org/2000/svg';
const LABEL = { width: 220, height: 22 };

type Point = [number, number];

function el(name: string, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** Draws every line anew at the nodes' current places. Call after the map was drawn. */
export function drawLinks(map: MindMap, links: Link[], activeId: string | null, actions: FrameActions) {
  const canvas = map.draw.node;
  canvas.querySelector(':scope > .mm-links')?.remove();
  if (!links.length) return;
  const layer = el('g', { class: 'mm-links' });
  for (const link of links) {
    const from = map.renderer.findNodeByUid(link.fromId) as LayoutNode | null;
    const to = map.renderer.findNodeByUid(link.toId) as LayoutNode | null;
    // Inside a folded node: no line until it is opened.
    if (from && to && !hidden(from) && !hidden(to)) layer.append(createLink(link, from, to, activeId, actions));
  }
  canvas.append(layer);
}

function hidden(node: LayoutNode): boolean {
  for (let at = node.parent; at; at = at.parent) if (at.getData('expand') === false) return true;
  return false;
}

/** Ends and bends of a line: between facing sides, or around the outside of nodes above or beside each other. */
function route(a: LayoutNode, b: LayoutNode): [Point, Point, Point, Point] {
  const mid = (n: LayoutNode): Point => [n.left + n.width / 2, n.top + n.height / 2];
  const [ax, ay] = mid(a);
  const [bx, by] = mid(b);
  if (a.left < b.left + b.width && b.left < a.left + a.width) {
    const out = a.dir === 'left' ? -1 : 1;
    const side = (n: LayoutNode, y: number): Point => [out > 0 ? n.left + n.width : n.left, y];
    const p = side(a, ay);
    const q = side(b, by);
    const x =
      (out > 0 ? Math.max(p[0], q[0]) : Math.min(p[0], q[0])) + out * (36 + Math.min(80, Math.abs(by - ay) / 5));
    return [p, [x, ay], [x, by], q];
  }
  if (a.top < b.top + b.height && b.top < a.top + a.height) {
    // Above them when something hangs on them: below, the line would run through that.
    const up = a.children.length > 0 || b.children.length > 0;
    const edge = (n: LayoutNode) => (up ? n.top : n.top + n.height);
    const p: Point = [ax, edge(a)];
    const q: Point = [bx, edge(b)];
    const far = 30 + Math.min(60, Math.abs(bx - ax) / 8);
    const y = up ? Math.min(p[1], q[1]) - far : Math.max(p[1], q[1]) + far;
    return [p, [ax, y], [bx, y], q];
  }
  const right = bx > ax ? 1 : -1;
  const p: Point = [ax + (right * a.width) / 2, ay];
  const q: Point = [bx - (right * b.width) / 2, by];
  const bend = right * Math.max(40, Math.abs(q[0] - p[0]) / 2);
  return [p, [p[0] + bend, p[1]], [q[0] - bend, q[1]], q];
}

function createLink(link: Link, a: LayoutNode, b: LayoutNode, activeId: string | null, actions: FrameActions) {
  const id = linkId(link);
  const [p, c, d, q] = route(a, b);
  const g = el('g', { class: 'mm-link' + (id === activeId ? ' active' : '') }) as SVGGElement;
  g.dataset.link = id;
  g.setAttribute('role', 'group');
  g.setAttribute('aria-label', `관계선${link.text ? `: ${link.text}` : ''}`);
  const path = `M ${p} C ${c} ${d} ${q}`;
  // An arrow head along the end of the curve.
  const angle = (Math.atan2(q[1] - d[1], q[0] - d[0]) * 180) / Math.PI;
  const head = el('path', { class: 'head', d: 'M 0,0 L -11,-5 L -8,0 L -11,5 Z' });
  head.setAttribute('transform', `translate(${q}) rotate(${angle})`);
  const middle = (i: 0 | 1) => (p[i] + 3 * c[i] + 3 * d[i] + q[i]) / 8;
  const { width, height } = LABEL;
  const holder = el('foreignObject', { x: middle(0) - width / 2, y: middle(1) - height / 2, width, height });
  const label = document.createElement('div');
  label.className = 'mm-link-label' + (link.text ? '' : ' empty');
  const name = document.createElement('span');
  name.textContent = link.text;
  name.title = '더블클릭: 이름 쓰기 · Delete: 관계선 지우기';
  label.append(name);
  holder.append(label);
  // The wide one, not seen, is easy to click.
  g.append(el('path', { class: 'hit', d: path }), el('path', { class: 'line', d: path }), head, holder);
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
