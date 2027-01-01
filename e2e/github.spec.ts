import { expect, test, type Page } from '@playwright/test';
import type { MemoryGithub } from '../src/core/github/memoryGithub';
import { EDITOR, activeTab, openDemoFile, showExplorerAtStart, sourceText } from './helpers';

/** Notes received from GitHub (PRD C-24), against the demo's pretend GitHub. */
const DIR = '/데모 폴더/GitHub 노트';

type Remote = MemoryGithub['remote'];
const change = (page: Page, patch: Partial<Remote>) =>
  page.evaluate(async (p) => {
    const { github } = await import('/src/core/github/index.ts' as string);
    Object.assign((github as MemoryGithub).remote, p);
  }, patch);
const onDisk = (page: Page, path: string) =>
  page.evaluate(async (p) => {
    const { fileSystem } = await import('/src/core/fs/index.ts' as string);
    return (await fileSystem.exists(p)) ? ((await fileSystem.readTextFile(p)) as string) : null;
  }, `${DIR}/${path}`);
const status = (page: Page) => page.locator('.status-github');
const menu = async (page: Page, item: RegExp) => {
  await page.getByRole('menuitem', { name: 'GitHub', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
};
const row = (page: Page, name: string) => page.locator('.explorer-row', { hasText: new RegExp(`^${name}$`) });

async function connect(page: Page) {
  await menu(page, /^GitHub 연결/);
  await expect(page.getByRole('dialog', { name: 'GitHub 연결' })).toContainText('DEMO-1234');
  await change(page, { approved: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(status(page)).toHaveText(/^GitHub \d\d:\d\d$/);
}
async function openFirstDay(page: Page) {
  await page.evaluate(() => localStorage.setItem('markdownmap.mode', 'editor'));
  await row(page, '일기').click();
  await row(page, '첫날.md').click();
  await expect(activeTab(page)).toContainText('첫날.md');
  await expect.poll(() => sourceText(page)).toContain('# 첫날');
}
async function start(page: Page) {
  await showExplorerAtStart(page);
  await page.addInitScript(() => localStorage.setItem('markdownmap.mode', 'editor'));
  await page.goto('/');
  await connect(page);
}
const FIRST = '# 첫날\n\n- 하나\n- 둘\n- 셋\n';

test('login with a code, then the notes are in the explorer', async ({ page }) => {
  await start(page);
  await expect(row(page, 'README.md')).toBeVisible();
  await openFirstDay(page);
  expect(await sourceText(page)).toBe(FIRST);
});

test('a change on GitHub comes into the open tab, together with an unsaved edit', async ({ page }) => {
  await start(page);
  await openFirstDay(page);
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('- 내 줄');
  await change(page, { files: { '일기/첫날.md': FIRST.replace('하나', '하나!'), '새 글.md': '# 새 글\n' } });
  await status(page).click();
  await expect.poll(() => sourceText(page)).toBe(FIRST.replace('하나', '하나!') + '- 내 줄');
  await expect(row(page, '새 글.md')).toBeVisible();
});

test('a saved change here is merged; the same line is asked about', async ({ page }) => {
  await start(page);
  await openFirstDay(page);
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('End');
  await page.keyboard.type(' 내 제목');
  await page.keyboard.press('Control+s');
  await expect.poll(() => onDisk(page, '일기/첫날.md')).toContain('첫날 내 제목');

  await change(page, { files: { 'README.md': '# 내 노트\n', '일기/첫날.md': FIRST.replace('셋', '셋!') } });
  await status(page).click();
  const merged = FIRST.replace('첫날', '첫날 내 제목').replace('셋', '셋!');
  await expect.poll(() => onDisk(page, '일기/첫날.md')).toBe(merged);
  await expect.poll(() => sourceText(page)).toBe(merged);

  const theirs = FIRST.replace('첫날', '첫날 바깥 제목').replace('셋', '셋!');
  await change(page, { files: { 'README.md': '# 내 노트\n', '일기/첫날.md': theirs } });
  await status(page).click();
  await expect(status(page)).toHaveText('GitHub: 확인할 파일 1개');
  expect(await onDisk(page, '일기/첫날.md')).toBe(merged);
  // Later: nothing changes, and it is still offered.
  await status(page).click();
  const dialog = page.getByRole('dialog', { name: '겹친 수정 고르기' });
  await expect(dialog).toContainText('일기/첫날.md');
  await page.keyboard.press('Escape');
  await expect(status(page)).toHaveText('GitHub: 확인할 파일 1개');
  await status(page).click();
  await dialog.getByLabel('바깥 것', { exact: true }).check();
  await dialog.getByRole('button', { name: '이대로 합치기' }).click();
  await expect.poll(() => onDisk(page, '일기/첫날.md')).toBe(theirs);
  await expect.poll(() => sourceText(page)).toBe(theirs);
  await expect(status(page)).toHaveText(/^GitHub \d\d:\d\d$/);
});

test('a file deleted on GitHub goes only after a yes', async ({ page }) => {
  await start(page);
  await change(page, { files: { 'README.md': '# 내 노트\n' } });
  await status(page).click();
  await expect(status(page)).toHaveText('GitHub: 확인할 파일 1개');
  expect(await onDisk(page, '일기/첫날.md')).toBe(FIRST);
  page.once('dialog', (d) => void d.accept());
  await status(page).click();
  await expect.poll(() => onDisk(page, '일기/첫날.md')).toBe(null);
  await expect(status(page)).toHaveText(/^GitHub \d\d:\d\d$/);
});

test('offline, login ended, logout: the notes stay', async ({ page }) => {
  await start(page);
  await change(page, { online: false });
  await status(page).click();
  await expect(status(page)).toHaveText('GitHub 오프라인');
  await change(page, { online: true, account: null, approved: false });
  await status(page).click();
  await expect(status(page)).toHaveText('GitHub 다시 로그인');
  await status(page).click();
  await expect(page.getByRole('dialog')).toContainText('DEMO-1234');
  await change(page, { approved: true });
  await expect(status(page)).toHaveText(/^GitHub \d\d:\d\d$/);
  await menu(page, /^로그아웃/);
  await expect(status(page)).toHaveCount(0);
  expect(await onDisk(page, 'README.md')).toBe('# 내 노트\n');
});

test('several repositories: the user chooses; none: says what to do', async ({ page }) => {
  await openDemoFile(page, ['README.md']);
  await change(page, { approved: true, repos: [] });
  await menu(page, /^GitHub 연결/);
  const dialog = page.getByRole('dialog', { name: 'GitHub 연결' });
  await expect(dialog.getByRole('alert')).toContainText('Install App');
  await change(page, {
    repos: [
      { full_name: 'demo/notes', private: true },
      { full_name: 'demo/open', private: false },
    ],
  });
  await dialog.getByRole('button', { name: '다시 시도' }).click();
  await expect(dialog.getByRole('button', { name: /demo\/open \(공개/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'demo/notes' }).click();
  await expect(status(page)).toHaveText(/^GitHub \d\d:\d\d$/);
});
