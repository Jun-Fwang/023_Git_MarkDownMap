/** Mind-map problems found in review (2026-12-30): each test is one way the wrong node was edited or something went missing. */
import { expect, test, type Page } from '@playwright/test';
import { EDITOR, newPlainTextTab, node, openDemoFile, setMode, sourceText, waitForNode } from './helpers';

async function openMap(page: Page, md: string) {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await newPlainTextTab(page);
  await page.locator(EDITOR).click();
  await page.keyboard.insertText(md);
  await setMode(page, 'mindmap');
}
const click = (page: Page, title: string) => node(page, title).click({ position: { x: 10, y: 10 } });
const active = (page: Page) => page.locator('g.smm-node.active');

test('a folded node opened with its button shows the summary and frame of its nodes', async ({ page }) => {
  await openMap(
    page,
    '# 뿌리\n\n- 가\n  - 하나 <!-- mm:{"sum":"모음","frame":"틀"} -->\n  - 둘 <!-- mm:{"sum":"모음","frame":"틀"} -->\n- 나\n',
  );
  await waitForNode(page, '모음');
  await click(page, '가');
  await page.keyboard.press('Control+/');
  await expect(node(page, '하나')).toHaveCount(0);
  await expect(page.locator('.mm-frame')).toHaveCount(0);
  await click(page, '나');
  await page.keyboard.press('Control+d'); // drawn anew while folded
  await expect(node(page, '나')).toHaveCount(2);
  await node(page, '가').hover();
  await page.locator('.smm-expand-btn').first().click();
  await waitForNode(page, '하나');
  await waitForNode(page, '모음');
  await expect(page.locator('.mm-frame')).toHaveCount(1);
});

test('the palette closes when a key moves its node, so it cannot colour another one', async ({ page }) => {
  await openMap(page, '# 뿌리\n\n- 가\n- 나\n');
  await waitForNode(page, '나');
  await node(page, '나').click({ button: 'right', position: { x: 10, y: 10 } });
  await expect(page.locator('.mm-palette')).toBeVisible();
  await page.getByRole('button', { name: '노랑' }).click();
  await expect(page.locator('.mm-palette')).toBeVisible();
  await click(page, '나');
  await node(page, '나').click({ button: 'right', position: { x: 10, y: 10 } });
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('.mm-palette')).toHaveCount(0);
});

test('arrow keys are right just after the layout changed', async ({ page }) => {
  await openMap(page, '# 뿌리\n\n- 가\n- 나\n  - 아래\n');
  await waitForNode(page, '아래');
  await page.locator('.mindmap-toolbar select').first().selectOption({ label: '논리 구조' });
  await click(page, '나');
  await page.keyboard.press('ArrowRight');
  await expect(active(page)).toHaveText(/아래/);
  await page.keyboard.press('ArrowLeft');
  await expect(active(page)).toHaveText(/나/);
});

test('an open dialog keeps its keys', async ({ page }) => {
  const md = '# 뿌리\n\n- 가\n- 나\n';
  await openMap(page, md);
  await waitForNode(page, '나');
  await click(page, '가');
  await page.keyboard.press('F1');
  const dialog = page.locator('.shortcuts-dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter'); // on ✕
  await expect(dialog).toHaveCount(0);
  await setMode(page, 'editor');
  expect(await sourceText(page)).toBe(md);
});

test('edits in quick succession never leave the map drawn twice', async ({ page }) => {
  await openMap(page, '# 뿌리\n\n' + Array.from({ length: 40 }, (_, i) => `- 노드${i}\n`).join(''));
  await waitForNode(page, '노드39');
  await page.getByTitle('전체 보기').click();
  await node(page, '노드3').click({ position: { x: 4, y: 4 } });
  // Two keys from inside the page, the second a little later each time: some of them come
  // while the map is being drawn. Looked at every time, since the next edit clears the canvas.
  const counts = await page.evaluate(async () => {
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const press = (key: string) =>
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key, code: key, altKey: true, bubbles: true, cancelable: true }),
      );
    const seen: number[] = [];
    for (let gap = 0; gap < 24; gap++) {
      press('ArrowDown');
      await wait(gap);
      press('ArrowUp');
      await wait(250);
      seen.push(document.querySelectorAll('g.smm-node').length);
    }
    return seen;
  });
  expect(counts).toEqual(counts.map(() => 41));
});

test('the keyboard gets back to a frame and a summary', async ({ page }) => {
  await openMap(
    page,
    '# 뿌리\n\n- 가 <!-- mm:{"sum":"모음","frame":"틀"} -->\n- 나 <!-- mm:{"sum":"모음","frame":"틀"} -->\n- 다\n',
  );
  await waitForNode(page, '모음');
  await click(page, '가');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(active(page)).toHaveCount(2);
  await page.keyboard.press('Control+Shift+B');
  await expect(page.locator('.mm-frame.active')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect(page.locator('.mm-frame')).toHaveCount(0);
  await click(page, '가');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(active(page)).toHaveCount(2);
  await page.keyboard.press('Control+]');
  await expect(active(page)).toHaveText(/모음/);
  await setMode(page, 'editor');
  expect(await sourceText(page)).toBe(
    '# 뿌리\n\n- 가 <!-- mm:{"sum":"모음"} -->\n- 나 <!-- mm:{"sum":"모음"} -->\n- 다\n',
  );
});
