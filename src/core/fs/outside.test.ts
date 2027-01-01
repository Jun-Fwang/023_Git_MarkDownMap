import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createMemoryFs, type MemoryTree } from './memoryFs';
import { readSettled, replaceEdit } from './outside';

describe('replaceEdit', () => {
  it('touches only what differs', () => {
    expect(replaceEdit('# 가\n\n나\n\n다\n', '# 가\n\n라\n\n다\n')).toEqual({ from: 5, to: 6, insert: '라' });
    expect(replaceEdit('aa', 'aaa')).toEqual({ from: 2, to: 2, insert: 'a' });
    expect(replaceEdit('같음', '같음')).toEqual({ from: 2, to: 2, insert: '' });
  });

  it('always gives the new text', () => {
    const text = fc.string({ unit: fc.constantFrom('a', 'b', '\n', '가', '😀') });
    fc.assert(
      fc.property(text, text, (from, to) => {
        const e = replaceEdit(from, to);
        expect(from.slice(0, e.from) + e.insert + from.slice(e.to)).toBe(to);
      }),
    );
  });
});

describe('readSettled', () => {
  const open = (text: string) => {
    const tree: MemoryTree = { 'a.md': text };
    return { tree, fs: createMemoryFs('r', tree) };
  };

  it('reads a changed file with its line endings', async () => {
    const { fs } = open('새 글\r\n둘\r\n');
    expect(await readSettled(fs, '/r/a.md', '옛 글', 1)).toEqual({ text: '새 글\n둘\n', eol: '\r\n', bom: false });
  });

  it('is null while the file is being written', async () => {
    const { tree, fs } = open('');
    const reading = readSettled(fs, '/r/a.md', '옛 글', 30);
    setTimeout(() => (tree['a.md'] = '다 쓴 글'), 5);
    expect(await reading).toBeNull();
    expect(await readSettled(fs, '/r/a.md', '옛 글', 1)).toMatchObject({ text: '다 쓴 글' });
  });

  it('tells a deleted file from one being replaced', async () => {
    const { tree, fs } = open('글');
    delete tree['a.md'];
    expect(await readSettled(fs, '/r/a.md', '글', 1)).toEqual({ gone: true });
    const reading = readSettled(fs, '/r/a.md', '글', 30);
    setTimeout(() => (tree['a.md'] = '새 글'), 5);
    expect(await reading).toBeNull();
  });
});
