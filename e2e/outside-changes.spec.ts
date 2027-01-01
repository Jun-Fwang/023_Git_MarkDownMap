import { expect, test, type Page } from '@playwright/test';
import { activeTab, EDITOR, openDemoFile, setMode, sourceText, waitForNode, node } from './helpers';

/** Files changed by other programs while they are open (PRD C-21), and merging them (C-22). */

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
  // Saving now would take the change out of the file: asked once, not again.
  const answers = [false, true];
  page.on('dialog', (d) => void (answers.shift() ? d.accept() : d.dismiss()));
  await page.keyboard.press('Control+s');
  await expect.poll(() => answers.length).toBe(1);
  expect(await readDisk(page)).toBe(NEW);
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toBe(OLD);
  await page.keyboard.type('!');
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toContain('!');
  expect(answers).toHaveLength(0);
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

const MINE = OLD + '내 글';
/** The last line, where `typeMine` writes too, and a heading, where it does not. */
const SAME_LINE = '# 아이디어 새 제목\n\n## 마인드맵\n### 노드 미리보기\n바깥 글';
const typeMine = async (page: Page) => {
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('내 글');
};
const dialog = (page: Page) => page.getByRole('dialog', { name: '겹친 수정 고르기' });

test('changes of different lines are merged without a question', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await typeMine(page);
  await writeOutside(page, OLD.replace('# 아이디어', '# 아이디어 새 제목'));
  await expect.poll(() => sourceText(page)).toBe(MINE.replace('# 아이디어', '# 아이디어 새 제목'));
  await expect(page.locator('.status-notice')).toContainText('합쳤습니다');
  await expect(bar(page)).toHaveCount(0);
  // The caret is still where the user was typing, and the merged text is not saved yet.
  await page.keyboard.type('!');
  expect(await sourceText(page)).toBe(MINE.replace('# 아이디어', '# 아이디어 새 제목') + '!');
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toBe(MINE.replace('# 아이디어', '# 아이디어 새 제목') + '!');
});

test('saving merges what was changed outside just before', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await typeMine(page);
  await writeOutside(page, OLD.replace('# 아이디어', '# 아이디어 새 제목'));
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toBe(MINE.replace('# 아이디어', '# 아이디어 새 제목'));
  await expect(saved(page)).toBeVisible();
});

for (const [label, last] of [
  ['내 것', '내 글'],
  ['바깥 것', '바깥 글'],
  ['둘 다', '내 글\n바깥 글'],
]) {
  test(`the same line changed on both sides is chosen side by side: ${label}`, async ({ page }) => {
    await openDemoFile(page, ['아이디어.md'], 'editor');
    await typeMine(page);
    await writeOutside(page, SAME_LINE);
    await expect(bar(page)).toContainText('같은 줄');
    expect(await sourceText(page)).toBe(MINE);
    await bar(page).getByRole('button', { name: '비교해서 고르기' }).click();
    await expect(dialog(page).locator('pre')).toHaveText(['내 글', '바깥 글']);
    await expect(dialog(page).locator('legend')).toContainText('### 노드 미리보기');
    const merge = dialog(page).getByRole('button', { name: '이대로 합치기' });
    await expect(merge).toBeDisabled();
    // Keys of the app do nothing behind the question.
    for (const key of ['Control+z', 'Control+s', 'Control+w']) await page.keyboard.press(key);
    await dialog(page).getByLabel(label, { exact: true }).check();
    await merge.click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    const result = `# 아이디어 새 제목\n\n## 마인드맵\n### 노드 미리보기\n${last}`;
    await expect.poll(() => sourceText(page)).toBe(result);
    expect(await readDisk(page)).toBe(SAME_LINE); // not written before the user saves
    await page.locator(EDITOR).click();
    await page.keyboard.press('Control+s');
    await expect.poll(() => readDisk(page)).toBe(result);
  });
}

test('saving over the same line asks first; leaving the question changes nothing', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await typeMine(page);
  await writeOutside(page, SAME_LINE);
  await page.keyboard.press('Control+s');
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  expect(await readDisk(page)).toBe(SAME_LINE);
  expect(await sourceText(page)).toBe(MINE);
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+s');
  await dialog(page).getByLabel('둘 다', { exact: true }).check();
  await dialog(page).getByRole('button', { name: '이대로 합치기' }).click();
  // The save goes on by itself.
  await expect.poll(() => readDisk(page)).toBe(SAME_LINE.replace('바깥 글', '내 글\n바깥 글'));
  await expect(saved(page)).toBeVisible();
});

test('nodes changed on both sides of a mind map are chosen in the same way', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'mindmap');
  await waitForNode(page, '노드 미리보기');
  await node(page, '노드 미리보기').click();
  await page.keyboard.press('F2');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('내 노드');
  await page.keyboard.press('Enter');
  await waitForNode(page, '내 노드');
  await writeOutside(page, NEW);
  await bar(page).getByRole('button', { name: '비교해서 고르기' }).click();
  await page.keyboard.press('Delete'); // not for the selected node
  await dialog(page).getByLabel('바깥 것', { exact: true }).check();
  await dialog(page).getByRole('button', { name: '이대로 합치기' }).click();
  await waitForNode(page, '밖에서 고침');
  expect(await sourceText(page)).toBe(NEW);
});

test('a mark at the start of a Windows file is kept', async ({ page }) => {
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await writeOutside(page, '\uFEFF# 하나\r\n');
  await expect.poll(() => sourceText(page)).toBe('# 하나\n');
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('둘');
  await page.keyboard.press('Control+s');
  await expect.poll(() => readDisk(page)).toBe('\uFEFF# 하나\r\n둘');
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
