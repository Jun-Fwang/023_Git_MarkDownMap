import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../markdown/render';
import { parseStyleComment, styleComment } from '../outline/nodeStyle';
import { allNodes, buildOutline, sliceRange } from '../outline/outline';
import { addImages, applyEdit, moveNode, renameNode, setNodeImage, setNodeStyle, type TreeOpResult } from './treeOps';

const outline = (md: string) => buildOutline(md, 'file');
const nodeOf = (md: string, title: string) => {
  const node = allNodes(outline(md)).find((n) => n.title === title);
  if (!node) throw new Error(`no node "${title}"`);
  return node;
};
function check(md: string, result: TreeOpResult | null): string {
  expect(result).not.toBeNull();
  expect(applyEdit(md, result!.edit)).toBe(result!.text);
  return result!.text;
}

const RED = '<!-- mm:{"bg":"#f28b82"} -->';

describe('style comment format', () => {
  it('round-trips and ignores unknown keys / bad values', () => {
    expect(parseStyleComment(styleComment({ bg: '#F28B82', bold: true, shape: 'pill' }))).toEqual({
      bg: '#f28b82',
      bold: true,
      shape: 'pill',
    });
    expect(parseStyleComment('<!-- mm:{"bg":"red","shape":"star","x":1,"bold":false} -->')).toEqual({});
    expect(parseStyleComment('<!-- mm:not json -->')).toEqual({});
    expect(parseStyleComment('<!-- just a comment -->')).toBeNull();
    expect(styleComment({})).toBe('');
  });
});

describe('Preview', () => {
  it('does not show style comments', () => {
    const html = renderMarkdown(`## 기능 ${RED}\n- 에디터 <!-- mm:{"bold":true} -->\n`);
    expect(html).not.toContain('mm:');
    expect(html).toContain('기능');
    expect(html).toContain('에디터');
  });
});

describe('outline with style comments', () => {
  it('reads the style of headings and list items; title and label leave the comment out', () => {
    const md = `# 루트\n\n## 기능 ${RED}\n- 에디터 <!-- mm:{"bold":true} -->\n- **굵은** 항목\n`;
    const feature = nodeOf(md, '기능');
    expect(feature.style).toEqual({ bg: '#f28b82' });
    expect(sliceRange(md, feature.labelRange!)).toBe('기능');
    expect(sliceRange(md, feature.styleRange!)).toBe(RED);
    const editor = nodeOf(md, '에디터');
    expect(editor.style).toEqual({ bold: true });
    expect(sliceRange(md, editor.labelRange!)).toBe('에디터');
    expect(nodeOf(md, '굵은 항목').style).toBeNull();
  });

  it('only a trailing mm: comment is a style; other comments stay part of the label', () => {
    const md = '## A <!-- note --> B\n';
    expect(nodeOf(md, 'A <!-- note --> B').style).toBeNull();
  });
});

describe('setNodeStyle', () => {
  const md = '# 루트\n\n## 기능\n- 에디터\n  - 하위\n\n## 일정\n';

  it('adds, replaces and removes the comment, changing nothing else', () => {
    const added = check(md, setNodeStyle(md, outline(md), nodeOf(md, '기능').id, { bg: '#f28b82' }));
    expect(added).toBe(`# 루트\n\n## 기능 ${RED}\n- 에디터\n  - 하위\n\n## 일정\n`);
    const replaced = check(added, setNodeStyle(added, outline(added), nodeOf(added, '기능').id, { bold: true }));
    expect(replaced).toBe('# 루트\n\n## 기능 <!-- mm:{"bold":true} -->\n- 에디터\n  - 하위\n\n## 일정\n');
    const removed = check(replaced, setNodeStyle(replaced, outline(replaced), nodeOf(replaced, '기능').id, {}));
    expect(removed).toBe(md);
  });

  it('can style a whole subtree in one edit', () => {
    const out = check(md, setNodeStyle(md, outline(md), nodeOf(md, '기능').id, { shape: 'pill' }, true));
    const c = '<!-- mm:{"shape":"pill"} -->';
    expect(out).toBe(`# 루트\n\n## 기능 ${c}\n- 에디터 ${c}\n  - 하위 ${c}\n\n## 일정\n`);
    expect(allNodes(outline(out)).filter((n) => n.style?.shape === 'pill')).toHaveLength(3);
  });

  it('returns null when nothing changes, and skips the virtual root', () => {
    expect(setNodeStyle(md, outline(md), nodeOf(md, '기능').id, {})).toBeNull();
    const plain = '## A\n## B\n';
    expect(setNodeStyle(plain, outline(plain), 'root', { bold: true })).toBeNull();
  });
});

describe('style comments survive other edits', () => {
  it('rename keeps the comment', () => {
    const md = `## 기능 ${RED}\n`;
    expect(check(md, renameNode(md, outline(md), nodeOf(md, '기능').id, '새 이름'))).toBe(`## 새 이름 ${RED}\n`);
  });

  it('moving a heading under a list item turns it into an item with the comment', () => {
    const md = `# R\n\n- 목록\n\n## 기능 ${RED}\n`;
    const out = check(
      md,
      moveNode(md, outline(md), nodeOf(md, '기능').id, { kind: 'child', targetId: nodeOf(md, '목록').id }),
    );
    expect(out).toContain(`  - 기능 ${RED}`);
    expect(nodeOf(out, '기능').style).toEqual({ bg: '#f28b82' });
  });

  it('moving a list item under a heading (new heading level) keeps the comment', () => {
    const md = `# R\n\n## A\n\n- 항목 ${RED}\n\n## B\n\n본문\n`;
    const out = check(
      md,
      moveNode(md, outline(md), nodeOf(md, '항목').id, { kind: 'child', targetId: nodeOf(md, 'B').id }),
    );
    expect(out).toContain(`### 항목 ${RED}`);
    expect(nodeOf(out, '항목').style).toEqual({ bg: '#f28b82' });
  });
});

describe('images in nodes (PRD M-17)', () => {
  const at = (md: string, id: string) => allNodes(buildOutline(md, 'file')).find((n) => n.id === id)!;
  const run = (md: string, id: string, src: string | null) => setNodeImage(md, buildOutline(md, 'file'), id, src)?.text;

  it('reads the images at the end of a label, not those inside it', () => {
    const md = '# A\n\n## 하나 ![그림](images/a.png) ![](b.png) <!-- mm:{"iw":300} -->\n\n- ![x](c.png) 글\n';
    const one = at(md, 'root/0');
    expect(one.title).toBe('하나');
    expect(one.images.map((i) => i.src)).toEqual(['images/a.png', 'b.png']);
    expect(one.style).toEqual({ iw: 300 });
    expect(md.slice(...one.labelRange!)).toBe('하나');
    expect(at(md, 'root/0/0').images).toEqual([]);
    expect(at(md, 'root/0/0').title).toBe('x 글');
  });

  it('adds, replaces and removes an image; a new image forgets the old width', () => {
    const md = '# A\n\n- 하나 <!-- mm:{"bg":"#aecbfa","iw":300} -->\n';
    const added = run(md, 'root/0', 'images/a.png')!;
    expect(added).toBe('# A\n\n- 하나 ![](images/a.png) <!-- mm:{"bg":"#aecbfa"} -->\n');
    expect(run(added, 'root/0', 'b c.png')).toBe('# A\n\n- 하나 ![](<b c.png>) <!-- mm:{"bg":"#aecbfa"} -->\n');
    expect(run(added, 'root/0', null)).toBe('# A\n\n- 하나 <!-- mm:{"bg":"#aecbfa"} -->\n');
    expect(run('# A\n', 'root', null)).toBeUndefined();
  });

  it('works on empty nodes and on the file name node', () => {
    expect(run('# A\n\n-\n', 'root/0', 'a.png')).toBe('# A\n\n- ![](a.png)\n');
    expect(run('글\n', 'root', 'a.png')).toBe('글\n\n## ![](a.png)\n');
  });

  it('renaming keeps the image, also when the node has no name', () => {
    const md = '## 하나 ![](a.png) <!-- mm:{"iw":99} -->\n';
    const o = (t: string) => buildOutline(t, 'file');
    const empty = renameNode(md, o(md), 'root/0', '')!.text;
    expect(empty).toBe('## ![](a.png) <!-- mm:{"iw":99} -->\n');
    expect(renameNode(empty, o(empty), 'root/0', '둘')!.text).toBe('## 둘 ![](a.png) <!-- mm:{"iw":99} -->\n');
  });

  it('several images become children, as one edit', () => {
    const md = '# A\n\n- 하나\n';
    const result = addImages(md, buildOutline(md, 'file'), 'root/0', ['a.png', 'b.png'])!;
    expect(result.text).toBe('# A\n\n- 하나\n  - ![](a.png)\n  - ![](b.png)\n');
    expect(applyEdit(md, result.edit)).toBe(result.text);
  });

  it('a colour for the whole subtree leaves each image width alone', () => {
    const md = '## 하나\n\n- ![](a.png) <!-- mm:{"iw":80} -->\n';
    expect(setNodeStyle(md, buildOutline(md, 'file'), 'root/0', { bold: true }, true)!.text).toBe(
      '## 하나 <!-- mm:{"bold":true} -->\n\n- ![](a.png) <!-- mm:{"bold":true,"iw":80} -->\n',
    );
  });
});
