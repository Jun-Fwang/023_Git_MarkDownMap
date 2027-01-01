import { expect, test, type Page } from '@playwright/test';
import { EDITOR, openDemoFile, setMode } from './helpers';

/** Printing and saving as PDF (PRD C-26). The browser build prints for both. */
interface Printed {
  shown: string[];
  title: string;
  html: string;
  color: string;
  margins: string;
}
/** Notes what would be on paper instead of opening the print dialog. */
const watchPrint = (page: Page) =>
  page.addInitScript(() => {
    window.print = () => {
      const paper = document.querySelector<HTMLElement>('.print-page')!;
      (window as unknown as { printed: Printed[] }).printed = [
        ...((window as unknown as { printed?: Printed[] }).printed ?? []),
        {
          shown: [...document.body.children]
            .filter((el) => getComputedStyle(el).display !== 'none')
            .map((el) => el.className),
          title: document.title,
          html: paper.innerHTML,
          color: getComputedStyle(paper).color,
          margins: getComputedStyle(document.documentElement).colorScheme,
        },
      ];
    };
  });
const printed = (page: Page) => page.evaluate(() => (window as unknown as { printed?: Printed[] }).printed ?? []);
const menu = async (page: Page, item: RegExp) => {
  await page.getByRole('menuitem', { name: '파일', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
};

test('only the document is on paper, in light colours, from any mode, with unsaved text', async ({ page }) => {
  await watchPrint(page);
  await page.addInitScript(() => localStorage.setItem('markdownmap.theme', 'dark'));
  await openDemoFile(page, ['기획', 'PRD.md'], 'editor');
  await page.locator(EDITOR).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n\n끝 **굵게**');
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  await page.keyboard.press('Control+p');
  await expect.poll(async () => (await printed(page)).length).toBe(1);
  const [one] = await printed(page);
  expect(one.shown).toEqual(['print-page markdown-body']);
  expect(one.title).toBe('PRD');
  expect(one.html).toContain('끝 <strong>굵게</strong>');
  expect(one.color).toBe('rgb(31, 35, 40)');
  expect(one.margins).toBe('light');
  await expect(page.locator('.print-page')).toHaveCount(0);

  await page.emulateMedia({ media: 'screen' });
  expect(await page.title()).toContain('MarkDownMap');
  await setMode(page, 'mindmap');
  await menu(page, /^인쇄/);
  await expect.poll(async () => (await printed(page)).length).toBe(2);
  expect((await printed(page))[1].html).toBe(one.html);
});

test('PDF로 저장 waits for the pictures and says where the file is', async ({ page }) => {
  await watchPrint(page);
  await openDemoFile(page, ['기획', '사진.md'], 'preview');
  await menu(page, /^PDF로 저장/);
  await expect(page.getByText('PDF로 저장했습니다: 사진.pdf')).toBeVisible({ timeout: 15_000 });
  const [one] = await printed(page);
  expect(one.html).toContain('<img');
});
