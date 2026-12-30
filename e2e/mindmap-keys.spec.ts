/**
 * PRD M-5 — editing the map from the keyboard as in XMind: Enter / Shift+Enter add a node
 * below / above, Tab a child, Ctrl+Enter a parent; typing on a node names it.
 */
import { expect, test, type Page } from '@playwright/test';
import { node, openDemoFile, sourceText, waitForNode, setMode } from './helpers';

/** Clicks a node's label (its center may be the 📄 button). */
async function select(page: Page, title: string) {
  const box = (await node(page, title).boundingBox())!;
  await page.mouse.click(box.x + 12, box.y + box.height / 2);
}

const nameBox = (page: Page) => page.locator('.mindmap-rename .ProseMirror');

async function addAndName(page: Page, key: string, name: string) {
  await page.keyboard.press(key);
  await expect(nameBox(page)).toBeFocused();
  await nameBox(page).fill(name);
  await nameBox(page).press('Enter');
  await waitForNode(page, name);
}

async function source(page: Page) {
  await setMode(page, 'editor');
  return sourceText(page);
}

test.beforeEach(async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'mindmap');
  await waitForNode(page, '마인드맵');
  await select(page, '마인드맵');
});

test('Enter adds below, Shift+Enter above, Tab a child', async ({ page }) => {
  await addAndName(page, 'Enter', '아래');
  await addAndName(page, 'Shift+Enter', '사이');
  await addAndName(page, 'Tab', '자식');
  // New headings get a blank line before them, as the document already does after "# 아이디어".
  expect(await source(page)).toBe('# 아이디어\n\n## 마인드맵\n### 노드 미리보기\n\n## 사이\n\n### 자식\n\n## 아래\n');
});

test('Ctrl+Enter puts a parent in between, and one Ctrl+Z takes it back', async ({ page }) => {
  await addAndName(page, 'Control+Enter', '상위');
  await setMode(page, 'editor');
  expect(await sourceText(page)).toBe('# 아이디어\n\n## 상위\n\n### 마인드맵\n\n#### 노드 미리보기\n');
  await setMode(page, 'mindmap');
  await waitForNode(page, '상위');
  await page.keyboard.press('Control+z'); // the name
  await waitForNode(page, '새 주제');
  await page.keyboard.press('Control+z'); // the node
  await expect(node(page, '새 주제')).toHaveCount(0);
  expect(await source(page)).toBe('# 아이디어\n\n## 마인드맵\n### 노드 미리보기\n');
});

test('typing on a node replaces its name; Tab while naming goes on with a child', async ({ page }) => {
  await page.keyboard.type('Plan');
  await expect(nameBox(page)).toHaveText('Plan');
  await page.keyboard.press('Tab');
  await waitForNode(page, 'Plan');
  await expect(nameBox(page)).toHaveText('새 주제');
  await page.keyboard.type('Step');
  await page.keyboard.press('Enter');
  await waitForNode(page, 'Step');
  // The keyboard is back on the map: the next letters name the new node again.
  await page.keyboard.type('Go');
  await page.keyboard.press('Escape');
  await expect(nameBox(page)).toHaveCount(0);
  expect(await source(page)).toBe('# 아이디어\n\n## Plan\n### 노드 미리보기\n\n### Step\n');
});

test('a Korean letter composed on a node goes into its name box whole', async ({ page }) => {
  // The input method's own events, as Windows sends them.
  await expect(page.getByLabel('주제 이름')).toBeFocused();
  await page.waitForTimeout(100); // the browser tells its input method about the focus
  const ime = await page.context().newCDPSession(page);
  for (const text of ['ㅎ', '하', '한']) {
    await ime.send('Input.imeSetComposition', { text, selectionStart: 1, selectionEnd: 1 });
  }
  await expect(nameBox(page)).toHaveText('한');
  await ime.send('Input.insertText', { text: '한' });
  await page.keyboard.press('Enter');
  await waitForNode(page, '한');
  expect(await source(page)).toBe('# 아이디어\n\n## 한\n### 노드 미리보기\n');
});

test('Alt+arrows reorder, Ctrl+D copies, Ctrl+/ folds', async ({ page }) => {
  await addAndName(page, 'Enter', '둘');
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('Control+d');
  await expect(node(page, '둘')).toHaveCount(2);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Control+/');
  await expect(node(page, '노드 미리보기')).toHaveCount(0);
  await page.keyboard.press('Control+/');
  await waitForNode(page, '노드 미리보기');
  expect(await source(page)).toBe('# 아이디어\n\n## 둘\n\n## 둘\n\n## 마인드맵\n### 노드 미리보기\n');
});

test('Ctrl+C / X / V move nodes, and lines from another app become nodes', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await addAndName(page, 'Enter', '둘');
  await select(page, '노드 미리보기');
  await page.keyboard.press('Control+x');
  await expect(node(page, '노드 미리보기')).toHaveCount(0);
  await select(page, '둘');
  await page.keyboard.press('Control+v');
  await waitForNode(page, '노드 미리보기');
  await page.evaluate(() => navigator.clipboard.writeText('가\n\t나\n다'));
  await select(page, '마인드맵');
  await page.keyboard.press('Control+v');
  await waitForNode(page, '나');
  expect(await source(page)).toBe('# 아이디어\n\n## 마인드맵\n\n### 가\n\n- 나\n\n### 다\n\n## 둘\n\n### 노드 미리보기\n');
});

test('typing without a pause loses no key while the map is redrawn', async ({ page }) => {
  // Enter, a name, Enter (saves), Enter (next node)… all in one go, with no waiting.
  await page.keyboard.press('Enter');
  for (let i = 1; i <= 8; i++) {
    await page.keyboard.type(`n${i}`);
    await page.keyboard.press(i % 4 === 0 ? 'Tab' : 'Enter');
    if (i % 4) await page.keyboard.press('Enter');
  }
  await page.keyboard.type('end');
  await page.keyboard.press('Enter');
  await waitForNode(page, 'end');
  expect((await source(page)).replace(/\n+/g, '\n')).toBe(
    '# 아이디어\n## 마인드맵\n### 노드 미리보기\n## n1\n## n2\n## n3\n## n4\n### n5\n### n6\n### n7\n### n8\n#### end\n',
  );
});
