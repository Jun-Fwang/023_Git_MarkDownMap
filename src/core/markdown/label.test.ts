import { describe, expect, it } from 'vitest';
import { buildOutline } from '../outline/outline';
import { isPartlyBold, labelHtml } from './label';

const node = (label: string) => buildOutline(`- ${label}\n`, 'FILE').children[0];
const html = (label: string) => {
  const { rich } = node(label);
  return rich && labelHtml(rich);
};
const RED = '<span style="color: #e03131">';

describe('label of a mind map node', () => {
  it('keeps bold, colour and the other inline formats', () => {
    expect(html('가 **나** *다* ~~라~~ `마`')).toBe('가 <strong>나</strong> <em>다</em> <del>라</del> <code>마</code>');
    expect(html('사과 <span style="color:red">빨강</span> 배')).toBe(`사과 ${RED}빨강</span> 배`);
    expect(html('**<span style="color:red">둘 다</span>**')).toBe(`<strong>${RED}둘 다</span></strong>`);
    expect(html('<span style="color:red">**둘** 다</span>')).toBe(`${RED}<strong>둘</strong> 다</span>`);
    expect(html('위<br>아래')).toBe('위<br>아래');
  });

  it('has a plain name without tags', () => {
    expect(node('사과 <span style="color:red">**빨강**</span> 배').title).toBe('사과 빨강 배');
    expect(node('위<br>아래').title).toBe('위 아래');
    expect(node('[x] **일** <!-- mm:{"bold":true} -->')).toMatchObject({ title: '☑ 일', style: { bold: true } });
  });

  it('plain labels need no HTML', () => {
    for (const label of ['가', 'a < b', '[링크](https://a.b)', 'List<String>', '![[사진.png]]'])
      expect(html(label)).toBeNull();
    expect(node('List<String>').title).toBe('List<String>');
  });

  it('nothing of the document becomes an element of its own', () => {
    expect(html('**a** <img src=x onerror=alert(1)> [b](javascript:alert(1)) ![c](d.png) e')).toBe(
      '<strong>a</strong> &#x3C;img src=x onerror=alert(1)> b c e',
    );
    expect(html('**a** <span style="color:red;position:fixed">b</span>')).not.toContain('<span');
    expect(html('<span style="color:red">끝이 없음')).toBe('끝이 없음');
  });

  it('knows a label that is only partly bold', () => {
    expect(['**가**', '가 **나**', '**가 *나***', '*가*'].map((l) => isPartlyBold(node(l).rich!))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });
});
