import { describe, expect, it } from 'vitest';
import { linksOf } from '../outline/links';
import { cleanStyle, parseStyleComment, styleComment, toggleMark } from '../outline/nodeStyle';
import { allNodes, buildOutline } from '../outline/outline';
import { addLink, changeLink, offsetNodes, resetOffsets } from './nodeExtras';
import {
  addParent,
  copyNodes,
  deleteNode,
  duplicateNode,
  moveNode,
  pasteNodes,
  renameNode,
  shiftNode,
} from './treeOps';

const outline = (md: string) => buildOutline(md, 'FILE');
const find = (md: string, title: string) => allNodes(outline(md)).find((n) => n.title === title)!;
const id = (md: string, title: string) => find(md, title).id;
/** "가→나:이름" for every line that is drawn. */
const lines = (md: string) => {
  const o = outline(md);
  const title = (i: string) => allNodes(o).find((n) => n.id === i)!.title;
  return linksOf(o).map((l) => `${title(l.fromId)}→${title(l.toId)}${l.text ? ':' + l.text : ''}`);
};
const link = (md: string, from: string, to: string) => addLink(md, outline(md), id(md, from), id(md, to))!.text;

const MD = '# 뿌리\n\n- 가\n  - 가1\n- 나\n- 다\n';

describe('relationship lines', () => {
  it('are drawn once, named and removed without a trace', () => {
    const one = link(MD, '가1', '다');
    expect(lines(one)).toEqual(['가1→다']);
    expect(addLink(one, outline(one), id(one, '가1'), id(one, '다'))).toBeNull();
    const l = linksOf(outline(one))[0];
    const named = changeLink(one, outline(one), l, '원인 --> "결과"')!.text;
    expect(lines(named)).toEqual(['가1→다:원인 --> "결과"']);
    expect(changeLink(named, outline(named), l, null)!.text).toBe(MD);
  });

  it('a second line to a node keeps the key when the first goes', () => {
    const two = link(link(MD, '가', '다'), '나', '다');
    const next = changeLink(two, outline(two), linksOf(outline(two))[0], null)!.text;
    expect(lines(next)).toEqual(['나→다']);
  });

  it('follow their nodes when moved, renamed or turned into headings', () => {
    let md = link(MD, '가1', '다');
    md = moveNode(md, outline(md), id(md, '다'), { kind: 'before', targetId: id(md, '가') })!.text;
    md = renameNode(md, outline(md), id(md, '가1'), '새')!.text;
    expect(lines(md)).toEqual(['새→다']);
  });

  it('a line to a deleted node does not go to a new one', () => {
    let md = link(MD, '가', '나');
    md = deleteNode(md, outline(md), id(md, '나'))!.text;
    expect(lines(md)).toEqual([]);
    expect(lines(link(md, '가1', '다'))).toEqual(['가1→다']);
  });

  it('copies get lines of their own; cut nodes keep theirs', () => {
    const md = link(link(MD, '가', '가1'), '가1', '다');
    const twice = duplicateNode(md, outline(md), id(md, '가'))!.text;
    expect(lines(twice)).toEqual(['가→가1', '가1→다', '가→가1']);
    const o = outline(twice);
    expect(linksOf(o)[2].toId.startsWith(linksOf(o)[2].fromId)).toBe(true);

    const clip = copyNodes(md, outline(md), [id(md, '다')]);
    const rest = deleteNode(md, outline(md), id(md, '다'))!.text;
    expect(lines(pasteNodes(rest, outline(rest), id(rest, '나'), clip, true)!.text)).toEqual(['가→가1', '가1→다']);
    const clip2 = copyNodes(md, outline(md), [id(md, '가1')]);
    const rest2 = deleteNode(md, outline(md), id(md, '가1'))!.text;
    expect(lines(pasteNodes(rest2, outline(rest2), id(rest2, '나'), clip2, true)!.text)).toEqual(['가→가1', '가1→다']);
  });

  it('a cut node gets its line back beside another line to the same node', () => {
    const md = link(link(MD, '가1', '다'), '나', '다');
    const clip = copyNodes(md, outline(md), [id(md, '가1')]);
    const rest = deleteNode(md, outline(md), id(md, '가1'))!.text;
    expect(lines(pasteNodes(rest, outline(rest), id(rest, '나'), clip, true)!.text).sort()).toEqual([
      '가1→다',
      '나→다',
    ]);
  });

  it('nodes from another document keep only the lines among them', () => {
    const a = link(link('- 묶음\n  - 가\n  - 나\n  - 다\n- 밖\n', '가', '나'), '가', '다');
    const withOut = link(a, '나', '밖');
    const clip = copyNodes(withOut, outline(withOut), [id(withOut, '묶음')]);
    // The other document has n1, and a line to a node that is gone.
    const b = '- 라 <!-- mm:{"key":"n1"} -->\n- 마 <!-- mm:{"links":[{"to":"n3"},{"to":"n2"}]} -->\n- 바\n';
    expect(lines(pasteNodes(b, outline(b), id(b, '바'), clip)!.text)).toEqual(['가→나', '가→다']);
  });
});

describe('places set by hand', () => {
  const at = (md: string, title: string) => find(md, title).style?.pos;
  it('add up per layout and are reset', () => {
    let md = offsetNodes(MD, outline(MD), [id(MD, '가'), id(MD, '가1')], 'mindMap', [30, -10])!.text;
    expect(at(md, '가1')).toBeUndefined(); // it hangs on 가
    md = offsetNodes(md, outline(md), [id(md, '가')], 'mindMap', [5, 5])!.text;
    md = offsetNodes(md, outline(md), [id(md, '가')], 'logicalStructure', [1, 2])!.text;
    expect(at(md, '가')).toEqual({ mindMap: [35, -5], logicalStructure: [1, 2] });
    md = resetOffsets(md, outline(md), [id(md, '가')], 'mindMap')!.text;
    expect(at(md, '가')).toEqual({ logicalStructure: [1, 2] });
    expect(resetOffsets(md, outline(md), [id(md, '가')], 'logicalStructure')!.text).toBe(MD);
  });
  it('go to a parent put in between', () => {
    const md = offsetNodes(MD, outline(MD), [id(MD, '나')], 'mindMap', [30, 0])!.text;
    const next = addParent(md, outline(md), id(md, '나'), '사이')!.text;
    expect([at(next, '사이'), at(next, '나')]).toEqual([{ mindMap: [30, 0] }, undefined]);
  });
  it('stay among siblings and go under a new parent or in a copy', () => {
    const md = offsetNodes(MD, outline(MD), [id(MD, '나')], 'mindMap', [30, 0])!.text;
    expect(at(shiftNode(md, outline(md), id(md, '나'), -1)!.text, '나')).toEqual({ mindMap: [30, 0] });
    expect(
      at(moveNode(md, outline(md), id(md, '나'), { kind: 'child', targetId: id(md, '다') })!.text, '나'),
    ).toBeUndefined();
    const twice = duplicateNode(md, outline(md), id(md, '나'))!.text;
    expect(allNodes(outline(twice)).flatMap((n) => (n.style?.pos ? [n.id] : []))).toEqual([id(md, '나')]);
  });
});

describe('markers and notes', () => {
  it('one priority at a time, several signs', () => {
    expect(toggleMark(['p1', 'star'], 'p2')).toEqual(['star', 'p2']);
    expect(toggleMark(['p2', 'star'], 'p2')).toEqual(['star']);
    expect(cleanStyle({ marks: ['flag', 'p3', 'p1', 'nope', 'star', 5] }).marks).toEqual(['p1', 'star', 'flag']);
  });
  it('a note of any text survives in the comment', () => {
    const note = '첫 줄 --> `코드`\n<!-- 둘째 -->\n\n"셋" \\n | 끝';
    const comment = styleComment({ note });
    expect(comment).not.toContain('\n');
    expect(parseStyleComment(comment)).toEqual({ note });
    const md = `- 가 ${comment}\n  - 나\n`;
    expect(outline(md).children[0]).toMatchObject({ title: '가', style: { note }, children: [{ title: '나' }] });
  });
  it('control characters, which a picture file cannot hold, are dropped', () => {
    expect(cleanStyle({ note: 'a\u0001b\n\tc', sum: 'x\u0002y' })).toEqual({ sum: 'x y', note: 'ab\n\tc' });
  });
  it('bad values are left out', () => {
    expect(
      cleanStyle({
        note: 5,
        marks: 'p1',
        pos: { mindMap: [1], x: ['a', 2], y: [1e9, 0] },
        key: 'a b',
        links: [1, null],
      }),
    ).toEqual({});
  });
});
