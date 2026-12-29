/** PRD M-17 — images inside mind-map nodes: paste, drop, resize, remove. */
import { expect, test, type Page } from '@playwright/test';
import { EDITOR, node, newPlainTextTab, openDemoFile, setMode, sourceText, waitForNode } from './helpers';

/** Sends a 200 × 100 PNG to the page as a paste, or as a drop at a point. */
async function sendImage(page: Page, how: 'paste' | { x: number; y: number }, name = 'image.png', count = 1) {
  await page.evaluate(
    async ([how, name, count]) => {
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 100;
      canvas.getContext('2d')!.fillRect(0, 0, 200, 100);
      const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
      const data = new DataTransfer();
      for (let i = 0; i < count; i++) data.items.add(new File([blob], name, { type: 'image/png' }));
      if (how === 'paste') {
        document.activeElement!.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
      } else {
        document
          .elementFromPoint(how.x, how.y)!
          .dispatchEvent(
            new DragEvent('drop', {
              dataTransfer: data,
              clientX: how.x,
              clientY: how.y,
              bubbles: true,
              cancelable: true,
            }),
          );
      }
    },
    [how, name, count] as const,
  );
}

const image = (page: Page) => page.locator('foreignObject .mm-image img');
const center = async (page: Page, title: string) => {
  const b = (await node(page, title).boundingBox())!;
  return { x: b.x + 12, y: b.y + b.height / 2 };
};
const source = async (page: Page) => {
  await setMode(page, 'editor');
  return sourceText(page);
};

test.beforeEach(async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'mindmap');
  await waitForNode(page, '마인드맵');
  const at = await center(page, '마인드맵');
  await page.mouse.click(at.x, at.y);
});

test('a pasted capture shows in the node and is saved in the images folder', async ({ page }) => {
  await sendImage(page, 'paste');
  await expect(image(page)).toBeVisible();
  const box = (await image(page).boundingBox())!;
  expect(Math.round(box.width)).toBe(200);
  expect(Math.round(box.height)).toBe(100);
  // The node grew around it: its frame holds the image and the label.
  const frame = (await page.locator('g.smm-node', { has: image(page) }).boundingBox())!;
  expect(frame.height).toBeGreaterThan(120);
  // The name can be changed and the image stays.
  await page.keyboard.type('Pic');
  await page.keyboard.press('Enter');
  await waitForNode(page, 'Pic');
  await expect(image(page)).toBeVisible();
  await expect(page.locator('.explorer-row', { hasText: /^images$/ })).toBeVisible();
  expect(await source(page)).toMatch(/## Pic !\[\]\(images\/image-\d{8}-\d{6}\.png\)\n/);
});

test('dropped files go into the node under the pointer; several become children', async ({ page }) => {
  await sendImage(page, await center(page, '노드 미리보기'), '사진 1.png');
  await expect(image(page)).toHaveCount(1);
  await sendImage(page, await center(page, '마인드맵'), 'b.png', 2);
  await expect(image(page)).toHaveCount(3);
  const text = await source(page);
  expect(text).toContain('### 노드 미리보기 ![](images/사진-1.png)\n');
  expect(text).toContain('### ![](images/b.png)\n');
  expect(text).toContain('### ![](images/b-2.png)');
});

test('dragging the corner resizes the image, double-click resets it, the palette removes it', async ({ page }) => {
  await sendImage(page, 'paste', 'a.png');
  await image(page).hover();
  const h = (await page.locator('foreignObject .mm-image-resize').boundingBox())!;
  await page.mouse.move(h.x + 6, h.y + 6);
  await page.mouse.down();
  await page.mouse.move(h.x - 44, h.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await image(page).boundingBox())!.width)).toBe(150);
  expect(await source(page)).toContain('## 마인드맵 ![](images/a.png) <!-- mm:{"iw":150} -->');
  await setMode(page, 'mindmap');
  await image(page).hover();
  await page.locator('foreignObject .mm-image-resize').dblclick();
  await expect.poll(async () => Math.round((await image(page).boundingBox())!.width)).toBe(200);
  await image(page).click({ button: 'right' });
  await page.getByRole('button', { name: '사진 빼기' }).click();
  await expect(image(page)).toHaveCount(0);
  expect(await source(page)).toContain('## 마인드맵\n');
});

test('an unsaved document is saved first', async ({ page }) => {
  await newPlainTextTab(page);
  await page.locator(EDITOR).click();
  await page.keyboard.insertText('# 새 지도\n\n## 가지\n');
  await setMode(page, 'mindmap');
  await waitForNode(page, '가지');
  const at = await center(page, '가지');
  await page.mouse.click(at.x, at.y);
  page.once('dialog', (d) => void d.accept('지도.md'));
  await sendImage(page, 'paste', 'c.png');
  await expect(image(page)).toBeVisible();
  expect(await source(page)).toBe('# 새 지도\n\n## 가지 ![](images/c.png)\n');
});

test('a missing image is shown as missing', async ({ page }) => {
  await setMode(page, 'editor');
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\n## 빈 사진 ![](images/없음.png)\n');
  await setMode(page, 'mindmap');
  await expect(page.locator('foreignObject .mm-image.empty')).toHaveText('사진 없음');
});
