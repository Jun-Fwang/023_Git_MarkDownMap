/** Bold, coloured and other formatted text of a node's name shows in the mind map (PRD M-21). */
import { expect, test, type Page } from '@playwright/test';
import { EDITOR, newPlainTextTab, openDemoFile, setMode, sourceText } from './helpers';

const RED = 'rgb(224, 49, 49)';
const MD = `# 뿌리 <span style="color:blue">파랑</span>

## 제목 **굵게**

- 사과 <span style="color:red">빨강</span> 배
  - **모두 굵게**
- 보통
`;

async function openMap(page: Page, md = MD) {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await newPlainTextTab(page);
  await page.locator(EDITOR).click();
  await page.keyboard.insertText(md);
  await setMode(page, 'mindmap');
  await expect(node(page, '사과')).toBeVisible();
}
const node = (page: Page, text: string) => page.locator('g.smm-node .mm-node', { hasText: text });
const css = (page: Page, text: string, part: string, name: string) =>
  node(page, text)
    .locator(part)
    .evaluate((el, n) => getComputedStyle(el).getPropertyValue(n), name);

test('bold and colour show inside the nodes, without their tags', async ({ page }) => {
  await openMap(page);
  await expect(node(page, '사과').locator(':scope > span')).toHaveText('사과 빨강 배');
  expect(await css(page, '사과', 'span span', 'color')).toBe(RED);
  expect(await css(page, '모두', 'strong', 'font-weight')).toBe('700');
  // In a heading, bold as a whole otherwise, the bold word stands out.
  expect(await css(page, '제목', ':scope > span', 'font-weight')).toBe('400');
  expect(await css(page, '제목', 'strong', 'font-weight')).toBe('700');
  // Blue on the blue root is put on white.
  expect(await css(page, '뿌리', 'span span', 'background-color')).toBe('rgb(255, 255, 255)');
  // Every label fits in the box the library made for it.
  const cut = await page
    .locator('g.smm-node foreignObject')
    .evaluateAll(
      (all) => all.filter((f) => f.querySelector('.mm-node')!.scrollWidth > f.getBoundingClientRect().width + 2).length,
    );
  expect(cut).toBe(0);
});

test('the formats stay when a node is renamed or moved', async ({ page }) => {
  await openMap(page);
  await node(page, '사과').click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('F2');
  const box = page.locator('.mindmap-rename');
  await expect(box).toHaveValue('사과 <span style="color:red">빨강</span> 배');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Enter');
  await expect(node(page, '사과').locator(':scope > span')).toHaveText('사과 빨강 배!');
  expect(await css(page, '사과', 'span span', 'color')).toBe(RED);
  await page.keyboard.press('Alt+ArrowDown');
  await setMode(page, 'editor');
  expect(await sourceText(page)).toContain(
    '- 보통\n- 사과 <span style="color:red">빨강</span> 배!\n  - **모두 굵게**\n',
  );
});

test('a map with formatted nodes can be saved as a picture', async ({ page }) => {
  await openMap(page, MD + '- 위<br>아래 `코드` a < b & **c**\n');
  await page.getByRole('button', { name: 'PNG' }).click();
  await expect(page.getByText(/저장했습니다: .*png/)).toBeVisible();
});
