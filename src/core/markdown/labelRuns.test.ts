import { describe, expect, it } from 'vitest';
import { buildOutline } from '../outline/outline';
import { labelHtml } from './label';
import { labelRuns, nesting, newColor, newMark, runsToLabel, type LabelMark, type LabelRun } from './labelRuns';

const read = (label: string) => {
  const md = `- ${label}\n`;
  const node = buildOutline(md, 'FILE').children[0];
  return labelRuns(md, node.content, node.labelRange![1]);
};
const shown = (runs: LabelRun[]) => runs.map((r) => r.text).join('');
const html = (label: string) => labelHtml(buildOutline(`- ${label}\n`, 'FILE').children[0].content);
/** Splits runs at the characters [from, to) and changes their marks. */
function change(runs: LabelRun[], from: number, to: number, marks: (m: LabelMark[]) => LabelMark[]) {
  let at = 0;
  return runs.flatMap((r) =>
    (r.raw !== undefined ? [r.text] : Array.from(r.text)).map((text) => {
      const inside = at >= from && at < to;
      at += text.length;
      return { ...r, text, marks: inside ? marks(r.marks) : r.marks };
    }),
  );
}

const LABELS = [
  '보통 글',
  '가 **나** *다* ~~라~~ `마`',
  '__가__ _나_ ~다~',
  '사과 <span style="color:red">빨강</span> 배',
  '**<span style="color: Red;">둘 다</span>**',
  '<span style="color:red">**둘** 다</span> 끝',
  '**가 *나* 다** ***라***',
  '별 \\*그대로\\* &amp; a < b & c',
  '[링크](https://a.b "제목") **[굵은 링크](c)** <https://x.y> https://z.w/a_b',
  '메일 a@b.co 끝',
  '위<br>아래<br/>끝',
  '`` a`b `` List<String> snake_case_name 2*3',
  '![그림](a.png) 뒤 글 <!-- 메모 -->',
  '배&#xBC30;**(국산)**',
  '<span style="color:red">끝이 없음',
];

describe('name of a node as runs', () => {
  it('an unedited name is written as it was', () => {
    for (const label of LABELS) {
      const runs = read(label);
      expect(runsToLabel(runs, nesting(runs))).toBe(label);
    }
  });

  it('shows the text without its marks', () => {
    expect(shown(read('별 \\*그대로\\* &amp; **가** [나](x) <span style="color:red">다</span>'))).toBe(
      '별 *그대로* & 가 나 다',
    );
    expect(shown(read('위<br>아래'))).toBe('위\n아래');
  });

  it('typing at the end changes nothing else', () => {
    for (const label of LABELS) {
      const runs = read(label);
      expect(runsToLabel([...runs, { text: ' 더', marks: [] }], nesting(runs))).toBe(`${label} 더`);
    }
  });

  it('new formats are written as in Preview', () => {
    const add = (label: string, from: number, to: number, m: LabelMark) =>
      runsToLabel(change(read(label), from, to, (marks) => [...marks, m]));
    expect(add('가 나 다', 2, 3, newMark('strong'))).toBe('가 **나** 다');
    expect(add('가 나 다', 2, 3, newMark('emphasis'))).toBe('가 *나* 다');
    expect(add('가 나 다', 2, 3, newMark('delete'))).toBe('가 ~~나~~ 다');
    expect(add('가 나 다', 2, 3, newColor('red'))).toBe('가 <span style="color:red">나</span> 다');
    // Spaces at the ends stay outside.
    expect(add('가 나 다', 1, 4, newMark('strong'))).toBe('가 **나** 다');
    // Next to a letter, punctuation still becomes bold.
    expect(html(add('배(국산)', 1, 5, newMark('strong')))).toBe('배<strong>(국산)</strong>');
    // Overlapping an italic part.
    expect(html(add('가나*다라*', 1, 3, newMark('strong')))).toBe('가<strong>나<em>다</em></strong><em>라</em>');
  });

  it('formats taken away leave the others', () => {
    const drop = (label: string, type: string) =>
      runsToLabel(change(read(label), 0, 99, (marks) => marks.filter((m) => m.type !== type)));
    expect(drop('**<span style="color:red">가</span>** 나', 'strong')).toBe('<span style="color:red">가</span> 나');
    expect(drop('**<span style="color:red">가</span>** 나', 'color')).toBe('**가** 나');
    expect(drop('__가__ \\*나', 'strong')).toBe('가 \\*나');
  });

  it('marks that would no longer be read are written another way', () => {
    const runs = read('_가_ 나');
    expect(html(runsToLabel([{ text: '앞', marks: [] }, ...runs]))).toBe('앞<em>가</em> 나');
  });

  it('a name on two lines becomes one line', () => {
    const md = '- 가 **나\n  다**\n';
    const node = buildOutline(md, 'FILE').children[0];
    expect(runsToLabel(labelRuns(md, node.content, node.labelRange![1]))).toBe('가 **나 다**');
  });
});
