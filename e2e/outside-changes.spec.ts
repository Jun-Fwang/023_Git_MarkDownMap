import { expect, test, type Page } from '@playwright/test';
import { activeTab, EDITOR, openDemoFile, setMode, sourceText, waitForNode, node } from './helpers';

/** Files changed by other programs while they are open (PRD C-21). */

const PATH = '/데모 폴더/아이디어.md';
const OLD = '# 아이디어\n\n## 마인드맵\n### 노드 미리보기\n';
const NEW = '# 아이디어\n\n## 마인드맵\n### 밖에서 고침 <!-- mm:{"bg":"#fdd663"} -->\n\n* 별표  \n';

/** What another program does to the demo folder (the page's own module, not the app). */
const writeOutside = (page: Page, text: string) =>
  page.evaluate(
    async ([path, content]) => {
      const { fileSystem } = await import(/* @vite-ignore */ '/src/core/fs/index.ts' as string);
      await fileSystem.writeTextFile(path, content);
    },
    [PATH, text],
  );
const readDisk = (page: Page) =>
  page.evaluate(async (path) => {
    const { fileSystem } = await import(/* @vite-ignore */ '/src/core/fs/index.ts' as string);
    return (await fileSystem.stamp(path)) as string | null;
  }, PATH);
const deleteOutside = (page: Page) =>
  page.evaluate(async () => {
    const { demoTree } = await import(/* @vite-ignore */ '/src/core/fs/memoryFs.ts' as string);
    delete demoTree['아이디어.md'];
  });
const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));
const bar = (page: Page) => page.locator('.outside-bar');
const saved = (page: Page) => page.locator('.statusbar', { hasText: '저장됨' });

test('a change from outside comes in by itself, as one undo step', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await writeOutside(page, NEW);
  await expect.poll(() => sourceText(page)).toBe(NEW);
  await expect(page.locator('.status-notice')).toContainText('밖에서 바뀌어');
  await expect(saved(page)).toBeVisible();
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+z');
  expect(await sourceText(page)).toBe(OLD);
  // Going back is the user's own change now: saved without a question.
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toBe(OLD);
});

test('Preview and the mind map show the change too', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'preview');
  await writeOutside(page, NEW);
  await comeBack(page);
  await expect(page.locator('.markdown-body h3')).toContainText('밖에서 고침');
  await setMode(page, 'mindmap');
  await writeOutside(page, OLD);
  await waitForNode(page, '노드 미리보기');
});

test('Windows line endings from outside are kept', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await writeOutside(page, '# 하나\r\n\r\n둘\r\n');
  await expect.poll(() => sourceText(page)).toBe('# 하나\n\n둘\n');
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('셋');
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toBe('# 하나\r\n\r\n둘\r\n셋');
});

for (const keep of [true, false]) {
  test(`unsaved changes are never replaced: ${keep ? 'keep mine' : 'take theirs'}`, async ({ page }) => {
    await openDemoFile(page, ['아이디어.md'], 'editor');
    await page.locator(EDITOR).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('내 글');
    await writeOutside(page, NEW);
    await expect(bar(page)).toContainText('저장하지 않은 수정');
    expect(await sourceText(page)).toBe(OLD + '내 글');
    await bar(page)
      .getByRole('button', { name: keep ? '내 내용 유지' : '바깥 내용 불러오기' })
      .click();
    await expect(bar(page)).toHaveCount(0);
    if (keep) {
      await page.keyboard.press('Control+s');
      await expect.poll(() => readDisk(page)).toBe(OLD + '내 글');
    } else {
      expect(await sourceText(page)).toBe(NEW);
      await expect(saved(page)).toBeVisible();
      await page.locator(EDITOR).click();
      await page.keyboard.press('Control+z'); // what was written here is not lost
      expect(await sourceText(page)).toBe(OLD + '내 글');
    }
  });
}

test('saving asks before it writes over a change from outside', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('내 글');
  const asked: string[] = [];
  let answer = false;
  page.on('dialog', (d) => {
    asked.push(d.message());
    void (answer ? d.accept() : d.dismiss());
  });
  await writeOutside(page, NEW);
  await page.keyboard.press('Control+s');
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toContain('밖에서 바뀌었습니다');
  expect(await readDisk(page)).toBe(NEW);
  expect(await sourceText(page)).toBe(OLD + '내 글');
  answer = true;
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toBe(OLD + '내 글');
  await expect(bar(page)).toHaveCount(0);
  await expect(saved(page)).toBeVisible();
  // Nothing changed outside since: no question.
  await page.keyboard.type('!');
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toBe(OLD + '내 글!');
  expect(asked).toHaveLength(2);
});

test('typing goes on while saving: the next save has all of it', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  page.on('dialog', (d) => void d.dismiss());
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+End');
  for (const c of 'abcde') {
    await page.keyboard.type(c);
    await page.keyboard.press('Control+s');
  }
  await expect.poll(() => readDisk(page)).toBe(OLD + 'abcde');
  await expect(saved(page)).toBeVisible();
});

test('a change waits until the block being edited is finished', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'preview');
  await page.locator('.markdown-body h3').click();
  await expect(page.locator('.ProseMirror:focus')).toBeVisible();
  await writeOutside(page, NEW);
  await expect(bar(page)).toContainText('편집을 끝내면');
  await expect(page.locator('.ProseMirror:focus')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.markdown-body h3')).toContainText('밖에서 고침');
  await expect(bar(page)).toHaveCount(0);
});

test('a change waits until the node name being edited is finished', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'mindmap');
  await waitForNode(page, '노드 미리보기');
  await node(page, '노드 미리보기').click();
  await page.keyboard.press('F2');
  await expect(page.locator('.mindmap-rename')).toBeVisible();
  await writeOutside(page, NEW);
  await expect(bar(page)).toBeVisible();
  await expect(page.locator('.mindmap-rename')).toBeVisible();
  await page.keyboard.press('Escape');
  await waitForNode(page, '밖에서 고침');
  await expect(bar(page)).toHaveCount(0);
});

test('a file deleted outside keeps its tab, and can be saved again', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await deleteOutside(page);
  await expect(bar(page)).toContainText('지워지거나 옮겨졌습니다');
  expect(await sourceText(page)).toBe(OLD);
  // The tab has the only copy now: closing it asks.
  let asked = 0;
  page.once('dialog', (d) => {
    asked++;
    void d.dismiss();
  });
  await page.keyboard.press('Control+w');
  await expect.poll(() => asked).toBe(1);
  await expect(activeTab(page)).toContainText('아이디어.md');
  await bar(page).getByRole('button', { name: '다시 저장' }).click();
  await expect.poll(() => readDisk(page)).toBe(OLD);
  await expect(bar(page)).toHaveCount(0);
  await expect(saved(page)).toBeVisible();
});
