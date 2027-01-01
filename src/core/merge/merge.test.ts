import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { conflictsIn, diffLines, joinChunks, lineEdits, merge3, mergeDocs } from './merge';

const doc = fc.array(fc.constantFrom('', 'a', 'b', '- 가', '- 나', '# 다'), { maxLength: 9 }).map((l) => l.join('\n'));
const merged = (base: string, mine: string, theirs: string) => joinChunks(mergeDocs(base, mine, theirs));

describe('merge3', () => {
  it('takes changes of different lines from both sides, neighbours too', () => {
    expect(merged('# 제목\n- 하나\n- 둘\n', '# 제목\n- 하나!\n- 둘\n', '# 제목\n- 하나\n- 둘?\n- 셋\n')).toBe(
      '# 제목\n- 하나!\n- 둘?\n- 셋\n',
    );
    // A child added under a node that was renamed on the other side.
    expect(merged('- 하나\n- 둘\n', '- 하나 새 이름\n- 둘\n', '- 하나\n  - 아이\n- 둘\n')).toBe(
      '- 하나 새 이름\n  - 아이\n- 둘\n',
    );
  });

  it('asks about the same line, and about lines added at the same place', () => {
    expect(merge3('- 가\n- 나', '- 가1\n- 나', '- 가2\n- 나')).toEqual([
      { mine: ['- 가1'], theirs: ['- 가2'] },
      { same: ['- 나'] },
    ]);
    const added = merge3('- 가\n', '- 가\n- 내것\n', '- 가\n- 바깥\n');
    expect(conflictsIn(added)).toBe(1);
    expect(joinChunks(added, ['both'])).toBe('- 가\n- 내것\n- 바깥\n');
    expect(joinChunks(added, ['theirs'])).toBe('- 가\n- 바깥\n');
  });

  it('asks when one side deleted what the other changed', () => {
    const chunks = merge3('# 가\n글\n# 나\n', '# 나\n', '# 가\n고친 글\n# 나\n');
    expect(conflictsIn(chunks)).toBe(1);
    expect(joinChunks(chunks, ['mine'])).toBe('# 나\n');
    expect(joinChunks(chunks, ['theirs'])).toBe('# 가\n고친 글\n# 나\n');
  });

  it('keeps everything nobody changed exactly', () => {
    const odd = '* 별표  \n\n\n__굵게__ \\* &amp;\t\n- 노드 <!-- mm:{"bg":"#fdd663"} -->\n';
    expect(merged(`가\n${odd}나`, `가!\n${odd}나`, `가\n${odd}나?`)).toBe(`가!\n${odd}나?`);
  });

  it('one-sided and equal changes need no question', () => {
    fc.assert(
      fc.property(doc, doc, (a, b) => {
        expect(joinChunks(merge3(a, b, a))).toBe(b);
        expect(joinChunks(merge3(a, a, b))).toBe(b);
        expect(joinChunks(merge3(a, b, b))).toBe(b);
      }),
    );
  });

  it('is the same from both sides, and never makes up or loses a line', () => {
    fc.assert(
      fc.property(doc, doc, doc, (base, mine, theirs) => {
        const one = merge3(base, mine, theirs);
        const other = merge3(base, theirs, mine);
        expect(other).toEqual(one.map((c) => (c.same ? c : { mine: c.theirs, theirs: c.mine })));
        const all = one.map((): 'mine' => 'mine');
        const lines = joinChunks(one, all).split('\n');
        const count = (t: string, l: string) => t.split('\n').filter((x) => x === l).length;
        for (const l of new Set(lines.filter(Boolean)))
          expect(count(mine, l) + count(theirs, l)).toBeGreaterThanOrEqual(lines.filter((x) => x === l).length);
        if (conflictsIn(one)) return;
        // Every line one side added is there.
        for (const side of [mine, theirs])
          for (const h of diffLines(base.split('\n'), side.split('\n')))
            for (const l of h.lines) expect(lines).toContain(l);
      }),
      { numRuns: 1000 },
    );
  });
});

describe('names of the mind map', () => {
  it('a line drawn on each side still ends at its own node', () => {
    const base = '- 가\n- 나\n- 다\n- 라\n- 마\n';
    const mine = '- 가 <!-- mm:{"links":[{"to":"n1"}]} -->\n- 나 <!-- mm:{"key":"n1"} -->\n- 다\n- 라\n- 마\n';
    const theirs = '- 가\n- 나\n- 다\n- 라 <!-- mm:{"links":[{"to":"n1"}]} -->\n- 마 <!-- mm:{"key":"n1"} -->\n';
    expect(merged(base, mine, theirs)).toBe(
      '- 가 <!-- mm:{"links":[{"to":"n1_2"}]} -->\n- 나 <!-- mm:{"key":"n1_2"} -->\n- 다\n' +
        '- 라 <!-- mm:{"links":[{"to":"n1"}]} -->\n- 마 <!-- mm:{"key":"n1"} -->\n',
    );
  });

  it('two groups made apart stay two; one made by both stays one', () => {
    const line = (n: string, sum?: string) => `- ${n}${sum ? ` <!-- mm:{"sum":"${sum}"} -->` : ''}\n`;
    const base = ['가', '나', '다'].map((n) => line(n)).join('');
    const mine = line('가', '요약') + line('나') + line('다');
    const theirs = line('가') + line('나') + line('다', '요약');
    expect(merged(base, mine, theirs)).toBe(line('가', '요약 2') + line('나') + line('다', '요약'));
    expect(merged(base, mine, mine.replace('다', '다!'))).toBe(line('가', '요약') + line('나') + line('다!'));
  });
});

describe('lineEdits', () => {
  it('turns one text into the other, leaving the lines between alone', () => {
    expect(lineEdits('가\n나\n다\n라', '가1\n나\n다\n라\n마')).toEqual([
      { from: 1, to: 1, insert: '1' },
      { from: 7, to: 7, insert: '\n마' },
    ]);
    fc.assert(
      fc.property(doc, doc, (a, b) => {
        let out = a;
        for (const e of lineEdits(a, b).reverse()) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
        expect(out).toBe(b);
      }),
      { numRuns: 1000 },
    );
  });

  it('is quick for large texts that have little in common', () => {
    const lines = (s: string) => Array.from({ length: 20_000 }, (_, i) => `${s}${i}`).join('\n');
    const t = performance.now();
    expect(lineEdits(lines('가'), lines('나'))).toHaveLength(1);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});
