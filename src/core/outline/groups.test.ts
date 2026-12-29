import { describe, expect, it } from 'vitest';
import {
  addParent,
  changeStyles,
  copyNodes,
  deleteNode,
  groupNodes,
  moveNode,
  moveNodes,
  pasteNodes,
  renameGroup,
  renameNode,
  setNodeImage,
} from '../treeOps/treeOps';
import { groupId, groupsOf, parseGroupId } from './groups';
import { styleComment } from './nodeStyle';
import { allNodes, buildOutline } from './outline';

const outline = (md: string) => buildOutline(md, 'file');
const id = (md: string, title: string) => allNodes(outline(md)).find((n) => n.title === title)!.id;
const spans = (md: string) =>
  allNodes(outline(md)).flatMap((p) =>
    groupsOf(p, 'sum').map((g) => `${g.name}: ${p.children.slice(g.first, g.last + 1).map((c) => c.title)}`),
  );

const LIST = '# 계획\n\n- 가\n- 나\n- 다\n- 라\n';
const group = (md: string, titles: string[], name = '요약') =>
  groupNodes(
    md,
    outline(md),
    titles.map((t) => id(md, t)),
    'sum',
    name,
  )!.text;

describe('summaries and frames (PRD M-18)', () => {
  it('gathers from the first to the last listed sibling, and names the nodes in the file', () => {
    const md = group(LIST, ['가', '다']);
    expect(spans(md)).toEqual(['요약: 가,나,다']);
    expect(md).toContain('- 나 <!-- mm:{"sum":"요약"} -->\n');
  });

  it('nodes under different parents get a group each; a second one gets its own name', () => {
    const md = '## A\n\n- 가\n- 나\n\n## B\n\n- 다\n';
    expect(spans(group(md, ['가', '나', '다']))).toEqual(['요약: 가,나', '요약: 다']);
    expect(spans(group(group(LIST, ['가', '나']), ['다', '라']))).toEqual(['요약: 가,나', '요약 2: 다,라']);
  });

  it('renames and dissolves', () => {
    const md = group(LIST, ['가', '나']);
    const g = { kind: 'sum' as const, parentId: 'root', name: '요약' };
    const named = renameGroup(md, outline(md), g, '첫 주')!.text;
    expect(spans(named)).toEqual(['첫 주: 가,나']);
    expect(renameGroup(named, outline(named), { ...g, name: '첫 주' }, null)!.text).toBe(LIST);
  });

  it('a node dragged away leaves the group; one moved inside or beside it stays', () => {
    const md = group(LIST, ['가', '나', '다']);
    const move = (what: string, kind: 'after' | 'child', to: string) =>
      spans(moveNode(md, outline(md), id(md, what), { kind, targetId: id(md, to) })!.text);
    expect(move('가', 'after', '라')).toEqual(['요약: 나,다']);
    expect(move('나', 'child', '라')).toEqual(['요약: 가,다']);
    expect(move('가', 'after', '나')).toEqual(['요약: 나,가,다']);
    expect(spans(deleteNode(md, outline(md), id(md, '가'))!.text)).toEqual(['요약: 나,다']);
  });

  it('a group moved or copied as a whole stays one', () => {
    const md = group('## A\n\n- 가\n- 나\n\n## B\n\n- 다\n', ['가', '나']);
    const ids = [id(md, '가'), id(md, '나')];
    const moved = moveNodes(md, outline(md), ids, { kind: 'child', targetId: id(md, 'B') })!.text;
    expect(spans(moved)).toEqual(['요약: 가,나']);
    const whole = pasteNodes(md, outline(md), id(md, 'B'), copyNodes(md, outline(md), ids))!.text;
    expect(spans(whole)).toEqual(['요약: 가,나', '요약: 가,나']);
    expect(copyNodes(md, outline(md), [ids[0]])).toBe('- 가');
    // Next to the group with the same name the copies stay out of it.
    expect(spans(pasteNodes(md, outline(md), id(md, 'A'), copyNodes(md, outline(md), ids))!.text)).toEqual([
      '요약: 가,나',
    ]);
  });

  it('typed text cannot break the comment', () => {
    const name = 'a --> b `c` -- "d" | \\ <!-- e';
    const md = group(LIST, ['가', '나'], name);
    expect(spans(md)).toEqual([`${name}: 가,나`]);
    expect(styleComment({ sum: name }).slice(4, -3)).not.toMatch(/--|>|`/);
    const code = changeStyles('- `x\n', outline('- `x\n'), ['root/0'], (s) => ({ ...s, sum: 'a`b' }))!.text;
    expect(outline(code).children[0].style).toEqual({ sum: 'a`b' });
    expect(parseGroupId(groupId({ kind: 'sum', parentId: 'root/1', name }))).toEqual({
      kind: 'sum',
      parentId: 'root/1',
      name,
    });
  });

  it('a new parent takes the place of a grouped node in its group', () => {
    const md = group(LIST, ['가', '나', '다']);
    const next = addParent(md, outline(md), id(md, '다'), '새')!.text;
    expect(spans(next)).toEqual(['요약: 가,나,새']);
  });

  it('a node keeps its look and group while it has no name', () => {
    const md = group(LIST, ['가', '나']);
    const bare = renameNode(md, outline(md), id(md, '가'), '')!.text;
    expect(outline(bare).children[0]).toMatchObject({ title: '', style: { sum: '요약' }, bodyRanges: [] });
    expect(renameNode(bare, outline(bare), 'root/0', '가')!.text).toBe(md);
  });
});

describe('items that start with something other than a name', () => {
  const CODE = '- ```js\n  let x\n  ```\n- 나\n';
  it('a name or an image goes above the content', () => {
    expect(renameNode(CODE, outline(CODE), 'root/0', '이름')!.text).toBe('- 이름\n\n  ```js\n  let x\n  ```\n- 나\n');
    expect(renameNode(CODE, outline(CODE), 'root/0', '')).toBeNull();
    expect(setNodeImage(CODE, outline(CODE), 'root/0', 'images/a.png')!.text).toBe(
      '- ![](images/a.png)\n\n  ```js\n  let x\n  ```\n- 나\n',
    );
  });
});

describe('copying nodes from different levels', () => {
  it('no copied node ends up under another', () => {
    const md = '# R\n\n## A\n\n- a1\n\n## B\n\n### B1\n\n## C\n';
    const paste = (titles: string[]) => {
      const clip = copyNodes(
        md,
        outline(md),
        titles.map((t) => id(md, t)),
      );
      const text = pasteNodes(md, outline(md), id(md, 'C'), clip)!.text;
      return allNodes(outline(text))
        .filter((n) => n.title === 'C')[0]
        .children.map((n) => n.title);
    };
    expect(paste(['A', 'B1'])).toEqual(['A', 'B1']);
    expect(paste(['a1', 'B'])).toEqual(['a1', 'B']);
  });
});
