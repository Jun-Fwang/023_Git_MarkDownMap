/** PRD M-18 — several nodes at once, summaries (one node for several) and frames. */
import { expect, test, type Page } from '@playwright/test';
import { EDITOR, newPlainTextTab, node, openDemoFile, setMode, sourceText, waitForNode } from './helpers';

const DOC = '# 여행\n\n- 첫날\n  - 공항\n  - 숙소\n  - 저녁\n- 둘째 날\n- 셋째 날\n- 마지막 날\n';
const at = async (page: Page, title: string) => {
  const b = (await node(page, title).boundingBox())!;
  return { x: b.x + 12, y: b.y + b.height / 2 };
};
async function click(page: Page, title: string, modifiers: ('Control' | 'Shift')[] = []) {
  const p = await at(page, title);
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.click(p.x, p.y);
  for (const m of modifiers) await page.keyboard.up(m);
}
const active = (page: Page) => page.locator('g.smm-node.active');
const source = async (page: Page) => {
  await setMode(page, 'editor');
  return sourceText(page);
};
const box = async (page: Page, title: string) => (await node(page, title).boundingBox())!;

test.beforeEach(async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await newPlainTextTab(page);
  await page.locator(EDITOR).click();
  await page.keyboard.insertText(DOC);
  await setMode(page, 'mindmap');
  await waitForNode(page, '첫날');
});

test('Ctrl+] gathers the selected nodes into one summary node, which can be named and dissolved', async ({ page }) => {
  await click(page, '공항');
  await click(page, '저녁', ['Shift']);
  await expect(active(page)).toHaveCount(3);
  await page.keyboard.press('Control+]');
  await expect(page.locator('.mindmap-rename .ProseMirror')).toHaveText('요약');
  await page.keyboard.type('Day one');
  await page.keyboard.press('Enter');
  await waitForNode(page, 'Day one');
  // Beside its nodes, level with the middle one.
  const summary = await box(page, 'Day one');
  const middle = await box(page, '숙소');
  expect(summary.x).toBeGreaterThan(middle.x + middle.width);
  expect(Math.abs(summary.y + summary.height / 2 - (middle.y + middle.height / 2))).toBeLessThan(6);
  expect(await source(page)).toContain(
    '  - 공항 <!-- mm:{"sum":"Day one"} -->\n  - 숙소 <!-- mm:{"sum":"Day one"} -->\n  - 저녁 <!-- mm:{"sum":"Day one"} -->\n',
  );
  await setMode(page, 'mindmap');
  await waitForNode(page, 'Day one');
  await click(page, 'Day one');
  await page.keyboard.press('Delete');
  await expect(node(page, 'Day one')).toHaveCount(0);
  await expect(node(page, '숙소')).toBeVisible();
  expect(await source(page)).toBe(DOC.trimEnd() + '\n');
});

test('a summary of first-level nodes left of the root is drawn on their left', async ({ page }) => {
  await click(page, '셋째 날');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(active(page)).toHaveCount(2);
  await page.keyboard.press('Control+]');
  await page.keyboard.press('Enter');
  await waitForNode(page, '요약');
  const [summary, member, root] = [await box(page, '요약'), await box(page, '셋째 날'), await box(page, '여행')];
  expect(member.x).toBeLessThan(root.x);
  expect(summary.x + summary.width).toBeLessThan(member.x);
});

test('Ctrl+Shift+B frames nodes; the frame makes room, is renamed and removed', async ({ page }) => {
  await click(page, '공항');
  await click(page, '숙소', ['Control']);
  await page.keyboard.press('Control+Shift+B');
  await expect(page.locator('.mindmap-rename .ProseMirror')).toHaveText('묶음');
  await page.keyboard.type('Move');
  await page.keyboard.press('Enter');
  const label = page.locator('.mm-frame-label');
  await expect(label).toHaveText('Move');
  const frame = (await page.locator('.mm-frame rect').boundingBox())!;
  const [inside, outside] = [await box(page, '숙소'), await box(page, '저녁')];
  expect(frame.y + frame.height).toBeGreaterThan(inside.y + inside.height);
  expect(outside.y).toBeGreaterThanOrEqual(frame.y + frame.height);
  await label.click();
  await expect(page.locator('.mm-frame.active')).toHaveCount(1);
  await page.keyboard.press('F2');
  await page.keyboard.type('Trip');
  await page.keyboard.press('Enter');
  await expect(label).toHaveText('Trip');
  await label.click({ button: 'right' });
  await page.getByRole('button', { name: '묶음 풀기' }).click();
  await expect(label).toHaveCount(0);
  expect(await source(page)).not.toContain('mm:');
});

test('a box dragged on empty canvas selects; colour, copy and delete work on all of them', async ({ page }) => {
  const [a, b] = [await box(page, '공항'), await box(page, '저녁')];
  await page.mouse.move(a.x + a.width + 60, a.y - 20);
  await page.mouse.down();
  await page.mouse.move(b.x + 10, b.y + b.height + 10, { steps: 8 });
  await page.mouse.up();
  await expect(active(page)).toHaveCount(3);
  await node(page, '숙소').click({ button: 'right', position: { x: 10, y: 8 } });
  await page.getByRole('button', { name: '노랑' }).click();
  await page.keyboard.press('Escape');
  await expect(active(page)).toHaveCount(3);
  await click(page, '첫날');
  await page.keyboard.press('Control+a');
  await expect(active(page)).toHaveCount(7);
  await click(page, '공항');
  await click(page, '저녁', ['Control']);
  await page.keyboard.press('Delete');
  await expect(node(page, '공항')).toHaveCount(0);
  await expect(node(page, '저녁')).toHaveCount(0);
  expect(await source(page)).toContain('- 첫날\n  - 숙소 <!-- mm:{"bg":"#fff475"} -->\n- 둘째 날\n');
  await page.keyboard.press('Control+z');
  expect((await sourceText(page)).match(/fff475/g)).toHaveLength(3);
});

test('several nodes are dragged together', async ({ page }) => {
  await click(page, '공항');
  await click(page, '숙소', ['Control']);
  const from = await at(page, '숙소');
  const to = await at(page, '둘째 날');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x + 5, to.y - 3, { steps: 12 });
  await page.waitForTimeout(80);
  await page.mouse.move(to.x + 8, to.y, { steps: 3 });
  await page.waitForTimeout(80);
  await page.mouse.up();
  await expect.poll(async () => (await sourceTextOf(page)).includes('- 둘째 날\n  - 공항\n  - 숙소\n')).toBe(true);
});
/** The document's text while the mind map is shown. */
const sourceTextOf = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.editor-host .cm-content')]
      .map((c) => [...c.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'))
      .join('\n===\n'),
  );

test('arrow keys go where they point on the left side too', async ({ page }) => {
  await click(page, '여행');
  await page.keyboard.press('ArrowLeft');
  await expect(active(page)).toHaveText(/셋째 날/);
  await page.keyboard.press('ArrowRight');
  await expect(active(page)).toHaveText(/여행/);
  await page.keyboard.press('ArrowRight');
  await expect(active(page)).toHaveText(/첫날/);
});

test('a summary or frame around nodes that have their own summary leaves room for it', async ({ page }) => {
  await setMode(page, 'editor');
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(
    '# 뿌리\n\n' +
      '- 가 <!-- mm:{"sum":"바깥","frame":"틀"} -->\n  - 하나 <!-- mm:{"sum":"안쪽 요약"} -->\n  - 둘 <!-- mm:{"sum":"안쪽 요약"} -->\n' +
      '- 나 <!-- mm:{"sum":"바깥","frame":"틀"} -->\n- 다\n- 라\n',
  );
  await setMode(page, 'mindmap');
  await waitForNode(page, '바깥');
  const [inner, outer] = [await box(page, '안쪽 요약'), await box(page, '바깥')];
  const frame = (await page.locator('.mm-frame rect').boundingBox())!;
  expect(inner.x + inner.width).toBeLessThan(frame.x + frame.width);
  expect(frame.x + frame.width).toBeLessThan(outer.x);
});
