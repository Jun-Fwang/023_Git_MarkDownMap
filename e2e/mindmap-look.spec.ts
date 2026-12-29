/** PRD M-19 — the map's look: long names, node buttons, copying a look, PNG export. */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { EDITOR, newPlainTextTab, node, openDemoFile, setMode, sourceText, waitForNode } from './helpers';

const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const LONG = '아주 긴 이름을 가진 노드는 잘리지 않고 여러 줄로 나뉘어 끝까지 다 보여야 합니다 그래야 읽을 수 있습니다';

async function openMap(page: Page, md: string) {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await newPlainTextTab(page);
  await page.locator(EDITOR).click();
  await page.keyboard.insertText(md);
  await setMode(page, 'mindmap');
}
const click = (page: Page, title: string, modifiers: ('Control' | 'Shift')[] = []) =>
  node(page, title).click({ position: { x: 10, y: 10 }, modifiers });

test('a long name wraps, and the preview buttons show only on the node in use', async ({ page }) => {
  await openMap(page, `# 뿌리\n\n- 가\n  - ${LONG}\n  - 나\n`);
  await waitForNode(page, '나');
  const label = page.locator('foreignObject .mm-node > span', { hasText: '아주 긴' });
  const height = await label.evaluate((el) => el.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(35);
  const buttons = node(page, '가').locator('.mm-node-btns');
  await expect(buttons).toBeHidden();
  await node(page, '가').hover();
  await expect(buttons).toBeVisible();
  await buttons.getByRole('button', { name: '하위 내용 미리보기' }).click();
  await expect(page.locator('.mindmap-card')).toBeVisible();
});

test('Ctrl+Alt+C / Ctrl+Alt+V carry colour, weight and shape to several nodes', async ({ page }) => {
  await openMap(
    page,
    '# 뿌리\n\n- 가 <!-- mm:{"bg":"#aecbfa","bold":true} -->\n- 나 <!-- mm:{"shape":"pill"} -->\n- 다\n',
  );
  await waitForNode(page, '다');
  await click(page, '가');
  await page.keyboard.press('Control+Alt+c');
  await click(page, '나');
  await click(page, '다', ['Control']);
  await page.keyboard.press('Control+Alt+v');
  await setMode(page, 'editor');
  const look = '<!-- mm:{"bg":"#aecbfa","bold":true} -->';
  expect(await sourceText(page)).toBe(`# 뿌리\n\n- 가 ${look}\n- 나 ${look}\n- 다 ${look}\n`);
});

test('the PNG holds the whole map with its colours, frames and images', async ({ page }) => {
  await openMap(
    page,
    `# 뿌리\n\n- 가 <!-- mm:{"bg":"#f28b82"} -->\n- 사진 ![](${PIXEL}) <!-- mm:{"iw":120} -->\n- 다 <!-- mm:{"frame":"틀"} -->\n`,
  );
  await waitForNode(page, '다');
  await expect(page.locator('foreignObject .mm-image img')).toBeVisible();
  // Zoomed and moved: the picture does not depend on the view.
  await page.mouse.move(600, 300);
  await page.mouse.wheel(0, -300);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'PNG' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.png$/);
  const path = await file.path();
  const url = 'data:image/png;base64,' + readFileSync(path).toString('base64');
  const seen = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    [c.width, c.height] = [img.width, img.height];
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const { data } = g.getImageData(0, 0, c.width, c.height);
    const count: Record<string, number> = {};
    for (let i = 0; i < data.length; i += 4) {
      const key = [data[i], data[i + 1], data[i + 2], data[i + 3]].join();
      count[key] = (count[key] ?? 0) + 1;
    }
    return { corner: [...data.slice(0, 4)].join(), count, w: c.width };
  }, url);
  expect(seen.corner).toBe('255,255,255,255');
  expect(seen.count['242,139,130,255']).toBeGreaterThan(500); // the coloured node
  expect(seen.count['47,111,235,255']).toBeGreaterThan(2000); // the root
  const [r, g, b] = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    c.getContext('2d')!.drawImage(img, 0, 0);
    return [...c.getContext('2d')!.getImageData(0, 0, 1, 1).data];
  }, PIXEL);
  expect(seen.count[`${r},${g},${b},255`]).toBeGreaterThan(20_000); // the 120 px image at 2×
});
