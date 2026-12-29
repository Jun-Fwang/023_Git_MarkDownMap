/**
 * Property tests: random documents × random operations.
 *
 * For every operation the parsed result must equal the same operation applied
 * to a plain tree of titles, and every body paragraph must still belong to its
 * node. This is what guarantees "drag a node in the mind map → the markdown
 * section moves with everything in it" (PRD success criterion 2).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allNodes, buildOutline, type OutlineNode } from '../outline/outline';
import {
  addChild,
  addParent,
  addSibling,
  applyEdit,
  changeStyles,
  copyNodes,
  deleteNode,
  deleteNodes,
  duplicateNode,
  groupNodes,
  moveNode,
  moveNodes,
  pasteNodes,
  renameNode,
  setNodeImage,
  shiftNode,
  type DropTarget,
} from './treeOps';

// --- random markdown documents ------------------------------------------------------------

interface Entry {
  kind: 'heading' | 'list';
  level: number; // heading level 1..6
  indent: number; // wanted list nesting
  body: boolean;
  marker: '-' | '*' | '1.' | '2.' | '3)';
}

const entryArb: fc.Arbitrary<Entry> = fc.record({
  kind: fc.constantFrom<'heading' | 'list'>('heading', 'list', 'list'),
  level: fc.integer({ min: 1, max: 6 }),
  indent: fc.integer({ min: 0, max: 3 }),
  body: fc.boolean(),
  marker: fc.constantFrom<Entry['marker']>('-', '-', '*', '1.', '2.', '3)'),
});

/** Renders entries as markdown with unique titles n0, n1, … and bodies "body nK". */
function render(entries: Entry[], blankLines: boolean, tabs = false): string {
  let out = '';
  let listDepth = -1; // nesting of the previous list item, -1 when not in a list
  entries.forEach((e, i) => {
    const title = `n${i}`;
    if (e.kind === 'heading') {
      if (out) out += listDepth >= 0 || blankLines ? '\n' : '';
      out += `${'#'.repeat(e.level)} ${title}\n`;
      if (e.body) out += `\nbody ${title}\n`;
      if (e.body || blankLines) out += '\n';
      listDepth = -1;
    } else {
      const depth = Math.min(e.indent, listDepth + 1);
      // 3-space steps so nesting works under "1." too; bodies sit at the item's content column.
      const pad = (tabs ? '\t' : '   ').repeat(depth);
      const inner = tabs ? pad + '\t' : pad + ' '.repeat(e.marker.length + 1);
      // Under a line of text a list only starts with 1.
      if (depth > listDepth && out && !out.endsWith('\n\n')) out += '\n';
      out += `${pad}${e.marker} ${title}\n`;
      if (e.body) out += `\n${inner}body ${title}\n\n`;
      listDepth = depth;
    }
  });
  return out;
}

const docArb = fc
  .tuple(fc.array(entryArb, { minLength: 1, maxLength: 12 }), fc.boolean(), fc.boolean())
  .map(([entries, blank, tabs]) => render(entries, blank, tabs));

// --- plain trees of titles --------------------------------------------------------------------

interface Plain {
  title: string;
  children: Plain[];
}

const toPlain = (n: OutlineNode): Plain => ({ title: n.title, children: n.children.map(toPlain) });

/** The visible top level: a virtual root (file name) is not a real node. */
const forest = (root: OutlineNode): Plain[] =>
  root.kind === 'root' && root.depth === 0 ? root.children.map(toPlain) : [toPlain(root)];

function locate(trees: Plain[], title: string): { list: Plain[]; index: number } | null {
  for (const [index, t] of trees.entries()) {
    if (t.title === title) return { list: trees, index };
    const hit = locate(t.children, title);
    if (hit) return hit;
  }
  return null;
}

/** Children list of a node; the virtual root's children are the forest itself. */
function childrenOf(trees: Plain[], node: OutlineNode): Plain[] {
  if (node.kind === 'root' && node.depth === 0) return trees;
  const at = locate(trees, node.title)!;
  return at.list[at.index].children;
}

function plainMove(trees: Plain[], title: string, kind: DropTarget['kind'], target: OutlineNode): Plain[] {
  const next = structuredClone(trees);
  const from = locate(next, title)!;
  const [moving] = from.list.splice(from.index, 1);
  if (kind === 'child') {
    childrenOf(next, target).push(moving);
  } else {
    const at = locate(next, target.title)!;
    at.list.splice(kind === 'after' ? at.index + 1 : at.index, 0, moving);
  }
  return next;
}

// --- helpers ----------------------------------------------------------------------------------

// 400 cases per property for everyday runs (verified locally with 5,000 on 2026-11-08).
const RUNS = { numRuns: 400 };
const outline = (md: string) => buildOutline(md, 'FILE');

function bodiesStayWithTheirNodes(md: string) {
  const tree = outline(md);
  for (const node of allNodes(tree)) {
    const own = node.bodyRanges.map(([s, e]) => md.slice(s, e)).join('\n');
    for (const m of own.matchAll(/body (n\d+)/g)) {
      expect(m[1], `body of ${m[1]} ended up under ${node.title}`).toBe(node.title);
    }
  }
  const count = (md.match(/body n\d+/g) ?? []).length;
  return count;
}

/** Picks a node index and a target index from the document's nodes. */
const pickArb = fc.record({
  a: fc.nat(),
  b: fc.nat(),
  kind: fc.constantFrom<DropTarget['kind']>('child', 'before', 'after'),
});

// --- properties ---------------------------------------------------------------------------------

describe('treeOps properties', () => {
  it('generated documents parse with every body under its own node', () => {
    fc.assert(
      fc.property(docArb, (md) => {
        bodiesStayWithTheirNodes(md);
      }),
      RUNS,
    );
  });

  it('moveNode == moving in a plain tree, and nothing is lost', () => {
    fc.assert(
      fc.property(docArb, pickArb, (md, pick) => {
        const tree = outline(md);
        const nodes = allNodes(tree);
        const node = nodes[pick.a % nodes.length];
        const target = nodes[pick.b % nodes.length];
        const result = moveNode(md, tree, node.id, { kind: pick.kind, targetId: target.id });

        const invalid =
          node.kind === 'root' ||
          node === target ||
          allNodes(node).includes(target) ||
          (pick.kind !== 'child' && target.kind === 'root');
        if (invalid) {
          expect(result).toBeNull();
          return;
        }
        const expected = plainMove(forest(tree), node.title, pick.kind, target);
        if (!result) {
          // A move that changes nothing returns null; the plain tree must agree.
          expect(expected).toEqual(forest(tree));
          return;
        }
        expect(applyEdit(md, result.edit)).toBe(result.text);
        const after = outline(result.text);
        expect(forest(after)).toEqual(expected);
        expect(bodiesStayWithTheirNodes(result.text)).toBe(bodiesStayWithTheirNodes(md));
      }),
      RUNS,
    );
  });

  it('deleteNode removes exactly that subtree', () => {
    fc.assert(
      fc.property(docArb, fc.nat(), (md, a) => {
        const tree = outline(md);
        const nodes = allNodes(tree);
        const node = nodes[a % nodes.length];
        const result = deleteNode(md, tree, node.id);
        if (node.kind === 'root') {
          expect(result).toBeNull();
          return;
        }
        const expected = structuredClone(forest(tree));
        const at = locate(expected, node.title)!;
        at.list.splice(at.index, 1);
        expect(applyEdit(md, result!.edit)).toBe(result!.text);
        expect(forest(outline(result!.text))).toEqual(expected);
        bodiesStayWithTheirNodes(result!.text);
      }),
      RUNS,
    );
  });

  it('addChild / addSibling insert exactly one node in the right place', () => {
    fc.assert(
      fc.property(docArb, fc.nat(), fc.boolean(), (md, a, asChild) => {
        const tree = outline(md);
        const nodes = allNodes(tree);
        const node = nodes[a % nodes.length];
        const result = asChild ? addChild(md, tree, node.id, 'NEW') : addSibling(md, tree, node.id, 'NEW');
        if (!asChild && node.kind === 'root') {
          expect(result).toBeNull();
          return;
        }
        const expected = structuredClone(forest(tree));
        const fresh = { title: 'NEW', children: [] };
        if (asChild) childrenOf(expected, node).push(fresh);
        else {
          const at = locate(expected, node.title)!;
          at.list.splice(at.index + 1, 0, fresh);
        }
        expect(applyEdit(md, result!.edit)).toBe(result!.text);
        const after = outline(result!.text);
        expect(forest(after)).toEqual(expected);
        bodiesStayWithTheirNodes(result!.text);
      }),
      RUNS,
    );
  });

  it('Shift+Enter, Ctrl+Enter, Alt+arrows and Ctrl+D match a plain tree', () => {
    const opArb = fc.constantFrom('before', 'parent', 'up', 'down', 'duplicate');
    fc.assert(
      fc.property(docArb, fc.nat(), opArb, (md, a, op) => {
        const tree = outline(md);
        const nodes = allNodes(tree).filter((n) => n.kind !== 'root');
        if (!nodes.length) return;
        const node = nodes[a % nodes.length];
        const expected = structuredClone(forest(tree));
        const { list, index } = locate(expected, node.title)!;
        let result;
        if (op === 'before') {
          result = addSibling(md, tree, node.id, 'NEW', 'before');
          list.splice(index, 0, { title: 'NEW', children: [] });
        } else if (op === 'parent') {
          result = addParent(md, tree, node.id, 'NEW');
          list[index] = { title: 'NEW', children: [list[index]] };
        } else if (op === 'duplicate') {
          result = duplicateNode(md, tree, node.id);
          list.splice(index + 1, 0, structuredClone(list[index]));
        } else {
          const by = op === 'up' ? -1 : 1;
          result = shiftNode(md, tree, node.id, by);
          if (!list[index + by]) {
            expect(result).toBeNull();
            return;
          }
          [list[index], list[index + by]] = [list[index + by], list[index]];
        }
        expect(applyEdit(md, result!.edit)).toBe(result!.text);
        expect(forest(outline(result!.text))).toEqual(expected);
        bodiesStayWithTheirNodes(result!.text);
      }),
      RUNS,
    );
  });

  it('copying a node and pasting it elsewhere adds the same subtree', () => {
    fc.assert(
      fc.property(docArb, fc.nat(), fc.nat(), (md, a, b) => {
        const tree = outline(md);
        const nodes = allNodes(tree);
        const node = nodes[a % nodes.length];
        const target = nodes[b % nodes.length];
        if (node.kind === 'root') return;
        const result = pasteNodes(md, tree, target.id, copyNodes(md, tree, [node.id]))!;
        const expected = structuredClone(forest(tree));
        childrenOf(expected, target).push(toPlain(node));
        expect(applyEdit(md, result.edit)).toBe(result.text);
        expect(forest(outline(result.text))).toEqual(expected);
        bodiesStayWithTheirNodes(result.text);
      }),
      RUNS,
    );
  });

  it('moveNodes / deleteNodes == the same on a plain tree, also with images, frames and empty names', () => {
    const several = fc.uniqueArray(fc.nat({ max: 11 }), { minLength: 1, maxLength: 5 });
    fc.assert(
      fc.property(docArb, several, pickArb, fc.boolean(), (plain, picks, pick, framed) => {
        let md = plain;
        const ids = [...new Set(picks.map((p) => allNodes(outline(md))[p % allNodes(outline(md)).length].id))];
        if (framed) md = groupNodes(md, outline(md), ids, 'frame', '틀')?.text ?? md;
        const tree = outline(md);
        const nodes = allNodes(tree);
        const listed = nodes.filter((n) => ids.includes(n.id) && n.kind !== 'root');
        const top = listed.filter((n) => !listed.some((o) => o !== n && allNodes(o).includes(n)));
        const target = nodes[pick.b % nodes.length];
        if (ids.includes('root')) return; // everything is inside the root

        const gone = structuredClone(forest(tree));
        for (const n of top) {
          const at = locate(gone, n.title)!;
          at.list.splice(at.index, 1);
        }
        const deleted = deleteNodes(md, tree, ids)!;
        expect(applyEdit(md, deleted.edit)).toBe(deleted.text);
        expect(forest(outline(deleted.text))).toEqual(gone);
        bodiesStayWithTheirNodes(deleted.text);

        const moving = top.filter((n) => n !== target);
        const result = moveNodes(md, tree, ids, { kind: pick.kind, targetId: target.id });
        if (
          !moving.length ||
          moving.some((n) => allNodes(n).includes(target)) ||
          (pick.kind !== 'child' && target.kind === 'root')
        ) {
          expect(result).toBeNull();
          return;
        }
        let expected = forest(tree);
        let last = target;
        for (const n of moving) {
          expected = plainMove(expected, n.title, pick.kind, pick.kind === 'after' ? last : target);
          last = n;
        }
        if (!result) {
          expect(expected).toEqual(forest(tree));
          return;
        }
        expect(applyEdit(md, result.edit)).toBe(result.text);
        expect(result.text).not.toMatch(/[\uE100-\uE103]/);
        expect(forest(outline(result.text))).toEqual(expected);
        expect(bodiesStayWithTheirNodes(result.text)).toBe(bodiesStayWithTheirNodes(md));
      }),
      RUNS,
    );
  });

  it('renameNode changes only that label', () => {
    fc.assert(
      fc.property(docArb, fc.nat(), (md, a) => {
        const tree = outline(md);
        const nodes = allNodes(tree).filter((n) => !(n.kind === 'root' && n.depth === 0));
        if (nodes.length === 0) return;
        const node = nodes[a % nodes.length];
        const result = renameNode(md, tree, node.id, 'RENAMED')!;
        expect(result.edit.insert).toBe('RENAMED');
        const expected = JSON.parse(
          JSON.stringify(forest(tree)).replace(`"title":"${node.title}"`, '"title":"RENAMED"'),
        );
        expect(forest(outline(result.text))).toEqual(expected);
      }),
      RUNS,
    );
  });

  it('items that start with a quote, code, a table or html keep it through every move', () => {
    const block = fc.constantFrom(
      (k: string) => [`> ${k}`],
      (k: string) => ['```js', `${k}`, '```'],
      (k: string) => [`    ${k}`],
      (k: string) => [`| ${k} |`, '| - |'],
      (k: string) => [`<div>${k}</div>`],
      (k: string) => [k],
      (k: string) => [`${k} <!-- mm:{"sum":"S"} -->`],
    );
    const itemArb = fc.record({ block, indent: fc.nat(2), marker: fc.constantFrom('-', '1.') });
    const key = (md: string, n: OutlineNode): string =>
      n.title || (/k\d+/.exec(n.bodyRanges.length ? md.slice(...n.bodyRanges[0]) : '')?.[0] ?? '');
    const keyed = (md: string, n: OutlineNode): Plain => ({
      title: key(md, n),
      children: n.children.map((c) => keyed(md, c)),
    });
    fc.assert(
      fc.property(
        fc.array(itemArb, { minLength: 2, maxLength: 7 }),
        fc.boolean(),
        pickArb,
        fc.nat(),
        (items, head, pick, more) => {
          let depth = -1;
          let md = head ? '## H\n\n' : '';
          items.forEach((it, i) => {
            depth = Math.min(it.indent, depth + 1);
            const pad = '   '.repeat(depth);
            const inner = pad + ' '.repeat(it.marker.length + 1);
            md += pad + it.marker + ' ' + it.block(`k${i}`).join('\n' + inner) + '\n';
          });
          if (head) md += '\n## Z\n';
          const tree = outline(md);
          const nodes = allNodes(tree);
          const at = (n: number) => nodes[n % nodes.length];
          const ids = [at(pick.a).id, at(more).id].filter((id, _, all) => id !== 'root' || all[0] === all[1]);
          const target = at(pick.b);
          const top = nodes.filter(
            (n) => ids.includes(n.id) && !nodes.some((o) => o !== n && ids.includes(o.id) && allNodes(o).includes(n)),
          );
          const moving = top.filter((n) => n !== target);
          const result = moveNodes(md, tree, ids, { kind: pick.kind, targetId: target.id });
          if (!result) return;
          // The same move on the plain tree, by key.
          const named = (n: OutlineNode) => ({ ...n, title: key(md, n) });
          let expected = tree.children.map((c) => keyed(md, c));
          let last = target;
          for (const n of moving) {
            expected = plainMove(expected, key(md, n), pick.kind, named(pick.kind === 'after' ? last : target));
            last = n;
          }
          const after = outline(result.text);
          expect(
            after.children.map((c) => keyed(result.text, c)),
            JSON.stringify([md, result.text]),
          ).toEqual(expected);
        },
      ),
      RUNS,
    );
  });

  it('items without a name, numbered or indented with tabs, keep every other node in its place', () => {
    const itemArb = fc.record({
      name: fc.constantFrom('', 'k', 'k', '![](i.png)', '<!-- mm:{"frame":"F"} -->', 'k <!-- mm:{"sum":"S"} -->'),
      indent: fc.nat(3),
      marker: fc.constantFrom('-', '*', '1.', '2.', '4)'),
      blank: fc.boolean(),
    });
    const action = fc.constantFrom('clear', 'name', 'image', 'delete', 'child', 'parent', 'move', 'move2', 'unstyle');
    interface Keyed {
      key: string;
      children: Keyed[];
    }
    const label = (n: OutlineNode) => n.title + (n.images.length ? '!' : '');
    const plain = (n: OutlineNode): Keyed => ({
      key: label(n),
      children: n.children.map((ch) => plain(ch)),
    });
    fc.assert(
      fc.property(
        fc.array(itemArb, { minLength: 2, maxLength: 7 }),
        fc.boolean(),
        action,
        pickArb,
        fc.nat(),
        (items, tabs, act, pick, more) => {
          let md = '';
          let prev = { depth: -1, empty: false };
          items.forEach((it, i) => {
            const depth = Math.min(it.indent, prev.depth + 1);
            const deeper = depth > prev.depth && i > 0;
            // An item without a name has its children directly under it, any other weak item a blank line above.
            if (i > 0 && !(deeper && prev.empty) && (deeper || it.blank)) md += '\n';
            md +=
              (tabs ? '\t' : '   ').repeat(depth) + `${it.marker} ${it.name.replace('k', `k${i}`)}`.trimEnd() + '\n';
            prev = { depth, empty: !it.name };
          });
          const tree = outline(md);
          const nodes = allNodes(tree).slice(1);
          fc.pre(nodes.length === items.length);
          const node = nodes[pick.a % nodes.length];
          const target = nodes[pick.b % nodes.length];
          const other = nodes[more % nodes.length];
          const keep = new Map<OutlineNode, Keyed>();
          const copy = (n: OutlineNode): Keyed => {
            const k = { key: label(n), children: n.children.map(copy) };
            keep.set(n, k);
            return k;
          };
          const want = copy(tree);
          const parentOf = (n: OutlineNode) => [...keep].find(([, k]) => k.children.includes(keep.get(n)!))![1];
          const me = keep.get(node)!;
          const run = () => {
            switch (act) {
              case 'clear':
                me.key = node.images.length ? '!' : '';
                return renameNode(md, tree, node.id, '');
              case 'name':
                me.key = 'new' + (node.images.length ? '!' : '');
                return renameNode(md, tree, node.id, 'new');
              case 'image':
                me.key = node.title + '!';
                return setNodeImage(md, tree, node.id, 'z.png');
              case 'unstyle':
                return changeStyles(md, tree, [node.id], () => ({}));
              case 'child':
                me.children.push({ key: 'new', children: [] });
                return addChild(md, tree, node.id, 'new');
              case 'parent': {
                const list = parentOf(node).children;
                list.splice(list.indexOf(me), 1, { key: 'new', children: [me] });
                return addParent(md, tree, node.id, 'new');
              }
              case 'delete': {
                const list = parentOf(node).children;
                list.splice(list.indexOf(me), 1);
                return deleteNode(md, tree, node.id);
              }
              default: {
                const ids = act === 'move' ? [node.id] : [node.id, other.id];
                const top = nodes.filter(
                  (n) =>
                    ids.includes(n.id) && !nodes.some((o) => o !== n && ids.includes(o.id) && allNodes(o).includes(n)),
                );
                if (top.some((n) => allNodes(n).slice(1).includes(target))) return null;
                let last = keep.get(target)!;
                for (const n of top.filter((t) => t !== target)) {
                  const from = parentOf(n).children;
                  const k = keep.get(n)!;
                  from.splice(from.indexOf(k), 1);
                  if (pick.kind === 'child') keep.get(target)!.children.push(k);
                  else {
                    const list = parentOf(target).children;
                    const at = list.indexOf(pick.kind === 'after' ? last : keep.get(target)!);
                    list.splice(pick.kind === 'after' ? at + 1 : at, 0, k);
                  }
                  last = k;
                }
                return moveNodes(md, tree, ids, { kind: pick.kind, targetId: target.id });
              }
            }
          };
          const result = run();
          if (!result) return;
          expect(applyEdit(md, result.edit)).toBe(result.text);
          expect(plain(outline(result.text)), JSON.stringify([act, node.id, md, result.text])).toEqual(want);
        },
      ),
      RUNS,
    );
  });
});
