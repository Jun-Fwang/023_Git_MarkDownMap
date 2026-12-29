/** Inputs from the reviews of 2026-12-30 that once lost text or moved nodes to the wrong place. */
import { describe, expect, it } from 'vitest';
import { allNodes, buildOutline, type OutlineNode } from '../outline/outline';
import {
  addChild,
  addImages,
  addSibling,
  changeStyles,
  deleteNode,
  deleteNodes,
  moveNode,
  moveNodes,
  pasteNodes,
  renameNode,
  setNodeImage,
} from './treeOps';

const outline = (md: string) => buildOutline(md, 'FILE');
const id = (md: string, title: string) => allNodes(outline(md)).find((n) => n.title === title)!.id;
/** "a(b c)" for a with children b and c. */
const shape = (md: string) => {
  const show = (n: OutlineNode): string =>
    (n.title || (n.images.length ? '!' : '_')) + (n.children.length ? `(${n.children.map(show).join(' ')})` : '');
  return show(outline(md));
};

describe('numbered lists', () => {
  const MD = '- 준비\n  1. 첫째\n  2. 둘째\n  3. 셋째\n- 끝\n';
  it('the rest stays a list when the first item goes', () => {
    const next = deleteNode(MD, outline(MD), id(MD, '첫째'))!.text;
    expect(shape(next)).toBe('FILE(준비(둘째 셋째) 끝)');
    expect(shape(renameNode(next, outline(next), 'root/0', '준비물')!.text)).toBe('FILE(준비물(둘째 셋째) 끝)');
    expect(shape(moveNode(MD, outline(MD), id(MD, '첫째'), { kind: 'after', targetId: id(MD, '둘째') })!.text)).toBe(
      'FILE(준비(둘째 첫째 셋째) 끝)',
    );
  });
  it('several move together', () => {
    const ids = [id(MD, '첫째'), id(MD, '끝')];
    expect(shape(moveNodes(MD, outline(MD), ids, { kind: 'after', targetId: id(MD, '둘째') })!.text)).toBe(
      'FILE(준비(둘째 첫째 끝 셋째))',
    );
  });
  it('right under a paragraph', () => {
    const md = '순서:\n1. 가\n2. 나\n3. 다\n';
    expect(shape(deleteNode(md, outline(md), id(md, '가'))!.text)).toBe('FILE(나 다)');
  });
});

describe('nodes without a name', () => {
  it('a cleared first child does not underline its parent', () => {
    const md = '- 부모\n  - 자식\n- 끝\n';
    const next = renameNode(md, outline(md), id(md, '자식'), '')!.text;
    expect(shape(next)).toBe('FILE(부모(_) 끝)');
    expect(shape(renameNode(next, outline(next), 'root/0/0', '자식')!.text)).toBe('FILE(부모(자식) 끝)');
  });
  it('a cleared item keeps children after a blank line', () => {
    const md = '- 부모\n\n  - 자식\n';
    expect(shape(renameNode(md, outline(md), id(md, '부모'), '')!.text)).toBe('FILE(_(자식))');
  });
  it('the last thing on a first child taken away', () => {
    const image = '- 부모\n  - ![](a.png)\n';
    expect(shape(setNodeImage(image, outline(image), 'root/0/0', null)!.text)).toBe('FILE(부모(_))');
    const frame = '- 부모\n  - <!-- mm:{"frame":"F"} -->\n';
    expect(shape(changeStyles(frame, outline(frame), ['root/0/0'], () => ({}))!.text)).toBe('FILE(부모(_))');
  });
  it('a name or an image does not take in the text below', () => {
    const md = '- \n바로 아래 문단\n\n끝\n';
    expect(setNodeImage(md, outline(md), 'root/0', 'a.png')!.text).toBe('- ![](a.png)\n\n바로 아래 문단\n\n끝\n');
    const list = '- \n  2. 나\n  3. 다\n';
    expect(shape(setNodeImage(list, outline(list), 'root/0', 'a.png')!.text)).toBe('FILE(!(나 다))');
  });
  it('an item inside an item on one line', () => {
    const md = '- - 가\n  - 나\n';
    expect(shape(renameNode(md, outline(md), 'root/0', '위')!.text)).toBe('FILE(위(가 나))');
  });
});

describe('html', () => {
  it('images go under an item with indented html', () => {
    const md = '1. 이름\n      <div>x</div>\n';
    const next = addImages(md, outline(md), 'root/0', ['a.png', 'b.png'])!.text;
    expect(next).toContain('이름');
    expect(next).toContain('![](a.png)');
    expect(next).toContain('![](b.png)');
  });
  it('an image on the file name after html', () => {
    const md = '<div>소개</div>\n## 제목\n';
    const next = addImages(md, outline(md), 'root', ['a.png'])!.text;
    expect(shape(next)).toBe('FILE(!)');
    expect(next).toContain('<div>소개</div>\n## 제목');
  });
});

it('a heading with only an image keeps its children when moved with others', () => {
  const md = '## ![](a.png)\n\n### 하위\n\n## B\n\n## C\n\n- c\n';
  const next = moveNodes(md, outline(md), ['root/0', 'root/1'], { kind: 'child', targetId: id(md, 'c') })!.text;
  expect(next).toBe('## C\n\n- c\n  - ![](a.png)\n    - 하위\n  - B\n');
});

it('pasted text with a code block keeps the code and the rest of the document', () => {
  const md = '## a\n\n## z\n\n본문\n';
  const next = pasteNodes(md, outline(md), id(md, 'a'), '설명입니다\n\n```js\nfoo()\n\n  bar()\n```')!.text;
  expect(shape(next)).toBe('FILE(a(설명입니다) z)');
  expect(next).toContain('foo()\n\n  bar()');
});

describe('names that look like markdown blocks', () => {
  const md = '- a <!-- mm:{"bg":"#ff0000"} -->\n  - 하위\n';
  it.each(['<div> 태그', '```', '~~~ js', 'a <!-- b', '---', '[x]: y', '<br>', '>인용', '</div>'])('%s', (name) => {
    const next = renameNode(md, outline(md), 'root/0', name)!.text;
    const node = outline(next).children[0];
    expect(node.title).toBe(name);
    expect(node.style).toEqual({ bg: '#ff0000' });
    expect(node.children.map((c) => c.title)).toEqual(['하위']);
  });
  it('a # at the end of a heading', () => {
    expect(
      outline(renameNode('## a\n\n## b\n', outline('## a\n\n## b\n'), 'root/0', 'C #')!.text).children[0].title,
    ).toBe('C #');
  });
});

describe('lists indented with tabs', () => {
  const MD = '- 부모\n\t- 자식\n\t\t- 손자\n- 끝\n';
  it('new nodes land on the right level', () => {
    expect(shape(addChild(MD, outline(MD), id(MD, '부모'), '새')!.text)).toBe('FILE(부모(자식(손자) 새) 끝)');
    expect(shape(addSibling(MD, outline(MD), id(MD, '자식'), '새')!.text)).toBe('FILE(부모(자식(손자) 새) 끝)');
  });
  it('nodes keep their children when moved', () => {
    expect(shape(moveNode(MD, outline(MD), id(MD, '자식'), { kind: 'child', targetId: id(MD, '끝') })!.text)).toBe(
      'FILE(부모 끝(자식(손자)))',
    );
  });
  it('tabs inside code stay', () => {
    const md = '- 가\n\t- 나\n\n\t\t```make\n\t\tall:\n\t\t\tgo\n\t\t```\n- 끝\n';
    const next = moveNode(md, outline(md), id(md, '나'), { kind: 'child', targetId: id(md, '끝') })!.text;
    expect(shape(next)).toBe('FILE(가 끝(나))');
    expect(next).toContain('\n      all:\n      \tgo\n');
  });
});

it('a selection that touches the root still means the nodes', () => {
  const md = '## a\n\n## b\n';
  expect(shape(deleteNodes(md, outline(md), ['root', 'root/0'])!.text)).toBe('FILE(b)');
});
