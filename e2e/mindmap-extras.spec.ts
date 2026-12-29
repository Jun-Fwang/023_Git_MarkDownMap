/** Relationship lines, markers, notes and places set by hand (PRD M-15, M-20). */
import { expect, test, type Page } from '@playwright/test';
import { EDITOR, newPlainTextTab, node, openDemoFile, setMode, sourceText, waitForNode } from './helpers';

const MD = '# 뿌리\n\n- 가\n  - 가1\n- 나\n- 다\n';
async function openMap(page: Page, md = MD) {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await newPlainTextTab(page);
  await page.locator(EDITOR).click();
  await page.keyboard.insertText(md);
  await setMode(page, 'mindmap');
  await waitForNode(page, '다');
}
const click = (page: Page, title: string) => node(page, title).click({ position: { x: 10, y: 10 } });
const source = async (page: Page) => {
  await setMode(page, 'editor');
  return sourceText(page);
};
const active = (page: Page) => page.locator('g.smm-node.active');

test('Ctrl+Shift+L and a click draw a line, which is named, undone and removed', async ({ page }) => {
  await openMap(page);
  await click(page, '가1');
  await page.keyboard.press('Control+Shift+L');
  await expect(page.locator('.mindmap-hint')).toBeVisible();
  await click(page, '다');
  await expect(page.locator('.mindmap-hint')).toHaveCount(0);
  const line = page.locator('.mm-link');
  await expect(line).toHaveClass(/active/);
  await page.keyboard.press('F2');
  await page.locator('.mindmap-rename').fill('원인');
  await page.keyboard.press('Enter');
  await expect(line.locator('.mm-link-label')).toHaveText('원인');
  // Inside a folded node there is no end to draw to.
  await click(page, '가');
  await page.keyboard.press('Control+/');
  await expect(line).toHaveCount(0);
  await page.keyboard.press('Control+/');
  await expect(line).toHaveCount(1);
  await line.locator('.mm-link-label span').click();
  await expect(line).toHaveClass(/active/);
  await page.keyboard.press('Delete');
  await expect(line).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(line).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(line).toHaveCount(0);
  expect(await source(page)).toBe(MD);
});

test('a line with the keyboard only; Esc calls it off', async ({ page }) => {
  await openMap(page);
  await click(page, '나');
  await page.keyboard.press('Control+Shift+L');
  await page.keyboard.press('Escape');
  await expect(page.locator('.mindmap-hint')).toHaveCount(0);
  await click(page, '가');
  await page.keyboard.press('Control+Shift+L');
  await page.keyboard.press('ArrowRight');
  await expect(active(page)).toHaveText(/가1/);
  await page.keyboard.press('Enter');
  await expect(page.locator('.mm-link')).toHaveCount(1);
  expect(await source(page)).toBe(
    '# 뿌리\n\n- 가 <!-- mm:{"links":[{"to":"n1"}]} -->\n  - 가1 <!-- mm:{"key":"n1"} -->\n- 나\n- 다\n',
  );
});

test('Ctrl+1 to 5 set the priority of the selected nodes; the palette has every marker', async ({ page }) => {
  await openMap(page);
  await click(page, '가');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(active(page)).toHaveCount(2);
  await page.keyboard.press('Control+1');
  await expect(page.locator('g.smm-node .mm-mark.p1')).toHaveCount(2);
  await click(page, '나');
  await page.keyboard.press('Control+2');
  await expect(node(page, '나').locator('.mm-mark')).toHaveText('2');
  await page.keyboard.press('Control+2');
  await expect(node(page, '나').locator('.mm-mark')).toHaveCount(0);
  await node(page, '나').click({ button: 'right', position: { x: 10, y: 10 } });
  await page.getByRole('button', { name: '진행 50%' }).click();
  await page.getByRole('button', { name: '별' }).click();
  await expect(node(page, '나').locator('.mm-mark')).toHaveCount(2);
  await page.keyboard.press('Escape');
  expect(await source(page)).toBe(
    '# 뿌리\n\n- 가 <!-- mm:{"marks":["p1"]} -->\n  - 가1\n- 나 <!-- mm:{"marks":["t50","star"]} -->\n- 다\n',
  );
});

test('F4 writes a note; it is saved on closing and opens from its button', async ({ page }) => {
  await openMap(page);
  await click(page, '나');
  await page.keyboard.press('F4');
  const note = page.getByRole('textbox', { name: '메모' });
  await note.fill('첫 줄\n둘째 줄');
  await page.keyboard.press('Escape');
  await expect(note).toHaveCount(0);
  const button = node(page, '나').getByRole('button', { name: /메모 보기/ });
  await expect(button).toHaveAttribute('title', '첫 줄\n둘째 줄');
  await button.click();
  await expect(note).toHaveValue('첫 줄\n둘째 줄');
  // Left open while the mode changes: nothing is lost.
  await note.fill('다시');
  expect(await source(page)).toBe('# 뿌리\n\n- 가\n  - 가1\n- 나 <!-- mm:{"note":"다시"} -->\n- 다\n');
});

test('Alt+drag moves only the place of a node with what hangs on it, at any zoom', async ({ page }) => {
  await openMap(page);
  await page.mouse.move(500, 600);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(300);
  const at = async (title: string) => (await node(page, title).boundingBox())!;
  const [a, a1, b] = [await at('가'), await at('가1'), await at('나')];
  const drag = async (dx: number, dy: number) => {
    const box = await at('가');
    await page.mouse.move(box.x + 8, box.y + 8);
    await page.keyboard.down('Alt');
    await page.mouse.down();
    await page.mouse.move(box.x + 8 + dx, box.y + 8 + dy, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await page.waitForTimeout(500);
  };
  await drag(60, -90);
  const [c, c1, d] = [await at('가'), await at('가1'), await at('나')];
  expect(Math.abs(c.x - a.x - 60)).toBeLessThan(3);
  expect(Math.abs(c.y - a.y + 90)).toBeLessThan(3);
  expect(Math.abs(c1.y - a1.y + 90)).toBeLessThan(3);
  expect(Math.abs(d.y - b.y)).toBeLessThan(3);
  // Over another node it is still only the place that changes.
  await drag(b.x - c.x, b.y - c.y);
  await expect(node(page, '가1')).toHaveCount(1);
  await page.getByRole('button', { name: '자동 정렬' }).click();
  await page.waitForTimeout(500);
  const e = await at('가');
  expect(Math.abs(e.x - a.x) + Math.abs(e.y - a.y)).toBeLessThan(4);
  await expect(page.getByRole('button', { name: '자동 정렬' })).toHaveCount(0);
  expect(await source(page)).toBe(MD);
});

test('lines, markers and notes are in the PNG', async ({ page }) => {
  await openMap(
    page,
    '# 뿌리\n\n- 가 <!-- mm:{"marks":["p1"],"note":"x","links":[{"to":"n1","text":"원인"}]} -->\n- 나\n- 다 <!-- mm:{"key":"n1"} -->\n',
  );
  await expect(page.locator('.mm-link')).toHaveCount(1);
  await page.getByRole('button', { name: 'PNG' }).click();
  await expect(page.getByText(/저장했습니다: .*png/)).toBeVisible();
});
