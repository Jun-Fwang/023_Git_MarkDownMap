/**
 * Preview: a section looks the same while it is edited as when it is read (PRD P-25):
 * every letter in its place at any window width, the same bullets and clear checkboxes.
 */
import { expect, test, type Page } from '@playwright/test';
import { EDITOR, newPlainTextTab, openDemoFile, setMode, sourceText } from './helpers';

const MD = `# 📋 할 일 모음

## 1. 첫째 묶음
- **진행 상태:** 자료를 보내고 답을 기다리는 중 / 화면 준비 중
- **할 일:**
  - [ ] 보고서용 사진 보내기
  - [x] 1차 검토 완료
  - [ ] 의견 2차 수정 중 *(※ 이 중 2건은 담당자에게 전달 필요)*
- 일반 항목

---

# 🛠️ Data Tools 업데이트 계획

## 대상
- \`Data Tools\` > \`01_Module\` > **항목 선택 패널 (Table)**
- **정렬 기능 추가**
  - 표에서 각 칸(예: 이름순, 번호순 등)을 기준으로 **오름차순 / 내림차순 정렬**할 수 있도록 만들고 긴 줄도 같은 곳에서 넘어가기
    - 셋째 단계
      1. 번호

> - [ ] 인용 안 체크
> - 인용 안 불릿
`;
const EDITING = '.editing .block-editor[data-ready]';

async function openPreview(page: Page) {
  await page.setViewportSize({ width: 1280, height: 1400 }); // all of it, so that nothing scrolls
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await newPlainTextTab(page);
  await page.locator(EDITOR).click();
  await page.keyboard.insertText(MD);
  await setMode(page, 'preview');
  await expect(page.locator('.preview-sub').first()).toBeVisible();
}

/** Every letter of the page with its place. */
const letters = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.querySelector('.markdown-body')!, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const n = walker.currentNode as Text;
      if (n.parentElement!.closest('.label-wrapper, button, .milkdown-slash-menu, .milkdown-toolbar')) continue;
      for (let i = 0; i < n.length; i++) {
        if (/\s/.test(n.data[i])) continue;
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        const r = range.getBoundingClientRect();
        out.push(`${n.data[i]} ${Math.round(r.x)},${Math.round(r.y)}`);
      }
    }
    for (const hr of document.querySelectorAll('.markdown-body hr')) {
      out.push(`hr ${Math.round(hr.getBoundingClientRect().y)}`);
    }
    return out;
  });

test('clicking into each item and out again moves nothing and changes nothing', async ({ page }) => {
  await openPreview(page);
  const before = await letters(page);
  for (const text of [
    '할 일 모음',
    '진행 상태',
    '보고서용',
    '1차 검토',
    '의견 2차',
    '대상',
    '01_Module',
    '표에서',
    '번호',
    '인용 안 체크',
  ]) {
    await page
      .locator('.preview-sub :is(h1, h2, li)', { hasText: text })
      .last()
      .click({ position: { x: 45, y: 12 } });
    await expect(page.locator(EDITING)).toHaveCount(1);
    await expect.poll(() => letters(page), text).toEqual(before);
    await page.keyboard.press('Escape');
    await expect(page.locator(EDITING)).toHaveCount(0);
    expect(await letters(page)).toEqual(before);
  }
  expect(await sourceText(page)).toBe(MD);
});

test('typing in one item changes only that line of the file', async ({ page }) => {
  await openPreview(page);
  for (const [text, end] of [
    ['1차 검토', '1차 검토 완료'],
    ['01_Module', '항목 선택 패널 (Table)**'],
  ]) {
    const was = await sourceText(page);
    const item = page.locator('.preview-sub li', { hasText: text }).last();
    await item.click({ position: { x: 45, y: 12 } });
    await expect(page.locator(EDITING)).toHaveCount(1);
    await page.waitForTimeout(300);
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    await page.keyboard.press('Escape');
    await expect(page.locator(EDITING)).toHaveCount(0);
    const now = (await sourceText(page)).split('\n');
    const changed = was.split('\n').flatMap((l, i) => (l === now[i] ? [] : [[l, now[i]]]));
    expect(now).toHaveLength(was.split('\n').length);
    expect(changed).toHaveLength(1);
    expect(changed[0][0]).toContain(end);
    expect(changed[0][1]).toContain('X');
  }
});

test('lines break at the same place in narrow and wide windows', async ({ page }) => {
  await openPreview(page);
  for (const width of [760, 830, 910, 1000]) {
    await page.setViewportSize({ width, height: 1400 });
    const before = await letters(page);
    await page
      .locator('.preview-sub h1')
      .first()
      .click({ position: { x: 60, y: 12 } });
    await expect(page.locator(EDITING)).toHaveCount(1);
    await expect.poll(() => letters(page), String(width)).toEqual(before);
    await page.keyboard.press('Escape');
    await expect(page.locator(EDITING)).toHaveCount(0);
  }
});

for (const scheme of ['light', 'dark'] as const) {
  test(`checkboxes are clear and bullets have the text's colour in both states: ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openPreview(page);
    const box = (selector: string, pseudo?: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el, p) => {
          const s = getComputedStyle(el, p);
          return [s.width, s.height, s.borderTopColor, s.backgroundColor, s.backgroundImage];
        }, pseudo);
    const read = [await box('.task-list-item input:not(:checked)'), await box('.task-list-item input:checked')];

    // At least 4.5:1 between the empty box's border and the page.
    const contrast = await page
      .locator('.task-list-item input:not(:checked)')
      .first()
      .evaluate((el) => {
        const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        const light = (color: string) => {
          g.fillStyle = color;
          g.fillRect(0, 0, 1, 1);
          const [r, gr, b] = [...g.getImageData(0, 0, 1, 1).data].map((v) =>
            v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
          );
          return 0.2126 * r + 0.7152 * gr + 0.0722 * b;
        };
        const [a, b] = [
          light(getComputedStyle(el).borderTopColor),
          light(getComputedStyle(document.body).backgroundColor),
        ];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
    expect(contrast).toBeGreaterThan(4.5);

    const color = await page
      .locator('.preview-sub li')
      .first()
      .evaluate((el) => getComputedStyle(el, '::marker').color);
    await page
      .locator('.preview-sub h1')
      .first()
      .click({ position: { x: 60, y: 12 } });
    await expect(page.locator(EDITING)).toHaveCount(1);
    expect([
      await box('.editing .label.unchecked', '::before'),
      await box('.editing .label.checked', '::before'),
    ]).toEqual(read);
    const bullet = page.locator('.editing .label.bullet').first();
    expect(await bullet.evaluate((el) => getComputedStyle(el, '::marker').color)).toBe(color);
    await expect(bullet.locator('svg')).toBeHidden();
  });
}

test('a click on a checkbox while editing still ticks it, and only it', async ({ page }) => {
  await openPreview(page);
  await page
    .locator('.preview-sub li', { hasText: '보고서용' })
    .last()
    .click({ position: { x: 45, y: 12 } });
  await expect(page.locator(EDITING)).toHaveCount(1);
  await page.waitForTimeout(300);
  await page.locator('.editing .label.unchecked').first().click();
  await expect(page.locator('.editing .label.checked')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.locator(EDITING)).toHaveCount(0);
  expect(await sourceText(page)).toBe(MD.replace('- [ ] 보고서용', '- [x] 보고서용'));
});
