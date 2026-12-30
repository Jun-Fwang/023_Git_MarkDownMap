/** PRD M-22 — a node's name is edited as it looks, with Preview's formatting keys. */
import { expect, test, type Page } from '@playwright/test';
import { EDITOR, newPlainTextTab, openDemoFile, setMode, sourceText } from './helpers';

// Written in more ways than the app writes: none of it may change unless it is edited.
const MD = `# 뿌리 <span style="color:blue">파랑</span> 끝

## 제목 **굵게** 보통

*  사과 <span style="color: Red">빨강</span> 배
    *  __모두 굵게__
*  [x] 끝낸 \`코드\` ~~취소~~ *기울임*
*  별 \\*그대로\\* &amp; [링크](https://a.b "c") 끝
*  위<br>아래
*  노랑 **배경** <!-- mm:{"bg":"#fdd663"} -->
*  아주 긴 이름이라서 **두 줄로** 넘어가는 노드입니다 그래서 고칠 때도 <span style="color:green">같은 자리에서</span> 줄이 바뀌어야 합니다

본문  두 칸   세 칸
+ 다른 목록
`;

const node = (page: Page, text: string) => page.locator('g.smm-node .mm-node', { hasText: text });
const box = (page: Page) => page.locator('.mindmap-rename .ProseMirror');

async function openMap(page: Page) {
  await page.setViewportSize({ width: 2000, height: 1000 }); // every node in the window
  await openDemoFile(page, ['아이디어.md'], 'editor');
  await newPlainTextTab(page);
  await page.locator(EDITOR).click();
  await page.keyboard.insertText(MD);
  await setMode(page, 'mindmap');
  await expect(node(page, '사과')).toBeVisible();
}

async function edit(page: Page, text: string) {
  await node(page, text).click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('F2');
  await expect(box(page)).toBeFocused();
  // Right after it got the focus, the editor takes a caret at the start for the browser's own.
  await page.waitForTimeout(250);
}

/** Selects characters [from, to) of the name with the keyboard. */
async function mark(page: Page, from: number, to: number) {
  await page.keyboard.press('Control+Home');
  for (let i = 0; i < from; i++) await page.keyboard.press('ArrowRight');
  for (let i = from; i < to; i++) await page.keyboard.press('Shift+ArrowRight');
}

async function source(page: Page) {
  await setMode(page, 'editor');
  return sourceText(page);
}

/** Each letter of an element: place on the page and look. */
const letters = (page: Page, selector: string, text: string) =>
  page
    .locator(selector, { hasText: text })
    .first()
    .evaluate((root) => {
      const out: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walker.nextNode()) {
        const n = walker.currentNode as Text;
        const s = getComputedStyle(n.parentElement!);
        const struck = !!n.parentElement!.closest('del');
        const mono = !!n.parentElement!.closest('code');
        for (let i = 0; i < n.length; i++) {
          if (/[\s☑☐]/.test(n.data[i])) continue;
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          out.push(
            [
              n.data[i],
              Math.round(r.x),
              Math.round(r.y),
              s.color,
              s.fontWeight,
              s.fontStyle,
              s.fontSize,
              struck,
              mono,
            ].join(),
          );
        }
      }
      return out;
    });

const NAMES = ['뿌리', '제목', '사과', '모두', '끝낸', '별', '위', '노랑', '아주 긴'];

/** The numbers of two lists of letters differ by a pixel at most, everything else not at all. */
function expectSame(a: string[], b: string[], what: string) {
  expect(b.length, what).toBe(a.length);
  a.forEach((line, i) => {
    const [ca, xa, ya, ...la] = line.split(',');
    const [cb, xb, yb, ...lb] = b[i].split(',');
    expect([cb, ...lb], what).toEqual([ca, ...la]);
    expect(Math.abs(+xa - +xb), `${what} x of ${ca}`).toBeLessThanOrEqual(1);
    expect(Math.abs(+ya - +yb), `${what} y of ${ca}`).toBeLessThanOrEqual(1);
  });
}

for (const zoomed of [false, true]) {
  test(`a name looks the same while it is edited${zoomed ? ', also on a zoomed map' : ''}`, async ({ page }) => {
    await openMap(page);
    if (zoomed) {
      await page.mouse.move(700, 500);
      await page.mouse.wheel(0, -200);
      await page.waitForTimeout(500);
    }
    let seen = 0;
    for (const name of NAMES) {
      const at = (await node(page, name).boundingBox())!;
      if (at.x < 0 || at.y < 90 || at.x + at.width > 2000 || at.y + at.height > 960) continue;
      seen++;
      const before = await letters(page, 'g.smm-node .mm-node > span', name);
      await edit(page, name);
      expectSame(before, await letters(page, '.mindmap-rename .ProseMirror', name), name);
      await page.keyboard.press('Escape');
      await expect(box(page)).toHaveCount(0);
    }
    expect(seen).toBeGreaterThan(zoomed ? 3 : 8);
    expect(await source(page)).toBe(MD);
  });
}

test('a name opened and saved without a change leaves the file as it was', async ({ page }) => {
  await openMap(page);
  for (const name of NAMES) {
    await edit(page, name);
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveCount(0);
  }
  expect(await source(page)).toBe(MD);
});

test('typing changes only the letters typed', async ({ page }) => {
  await openMap(page);
  for (const name of ['사과', '모두', '별', '노랑']) {
    await edit(page, name);
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.keyboard.press('Enter');
    await expect(node(page, name)).toContainText('!');
  }
  expect(await source(page)).toBe(
    MD.replace('</span> 배', '</span> 배!')
      .replace('__모두 굵게__', '__모두 굵게!__')
      .replace('"c") 끝', '"c") 끝!')
      .replace('**배경**', '**배경!**'),
  );
});

test('formatting keys work as in Preview and write the same markdown', async ({ page }) => {
  await openMap(page);
  const run = async (name: string, from: number, to: number, keys: string[], part: string | null) => {
    await edit(page, name);
    await mark(page, from, to);
    for (const key of keys) await page.keyboard.press(key);
    if (part) await expect(box(page).locator(part)).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveCount(0);
  };
  await run('사과', 0, 2, ['Control+b'], 'strong');
  await run('노랑', 0, 2, ['Control+k', 'r'], 'span[style*="224"]');
  await run('위', 0, 1, ['Control+i'], 'em');
  await run('제목', 0, 2, ['Control+Alt+x'], 'del');
  let now = await source(page);
  const want = MD.replace('*  사과', '*  **사과**')
    .replace('노랑 **', '<span style="color:red">노랑</span> **')
    .replace('위<br>', '*위*<br>')
    .replace('## 제목', '## ~~제목~~');
  expect(now).toBe(want);

  // The same keys take the formats away.
  await setMode(page, 'mindmap');
  await expect(node(page, '사과')).toBeVisible();
  await run('사과', 0, 2, ['Control+b'], null);
  await run('노랑', 0, 2, ['Control+k', 'x'], null);
  await run('위', 0, 1, ['Control+i'], null);
  await run('제목', 0, 2, ['Control+Alt+x'], null);
  now = await source(page);
  expect(now).toBe(MD);
});

test('a colour can be picked with the mouse, and a format goes on with what is typed', async ({ page }) => {
  await openMap(page);
  await edit(page, '노랑');
  await mark(page, 0, 2);
  await page.keyboard.press('Control+k');
  await page.locator('.color-pick-green').click();
  await expect(box(page)).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Control+b');
  await page.keyboard.type(' 보통');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.press('Control+b');
  await page.keyboard.type('둘째 줄');
  await page.keyboard.press('Enter');
  await expect(node(page, '둘째 줄').locator('br')).toHaveCount(1);
  expect(await source(page)).toBe(
    MD.replace('노랑 **배경**', '<span style="color:green">노랑</span> **배경** 보통<br>**둘째 줄**'),
  );
});

test('Ctrl+Z in the box takes back a format, then closes it', async ({ page }) => {
  await openMap(page);
  await edit(page, '사과');
  await page.keyboard.press('Control+b');
  await expect(box(page).locator('strong').first()).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(box(page).locator('strong')).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(box(page).locator('strong').first()).toBeVisible();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
  expect(await source(page)).toBe(MD);
});

test('Korean composed inside a bold name stays bold', async ({ page }) => {
  await openMap(page);
  await edit(page, '모두');
  await page.keyboard.press('End');
  await page.waitForTimeout(100);
  const ime = await page.context().newCDPSession(page);
  for (const text of ['ㅎ', '하', '한']) {
    await ime.send('Input.imeSetComposition', { text, selectionStart: 1, selectionEnd: 1 });
  }
  await ime.send('Input.insertText', { text: '한' });
  await page.keyboard.press('Enter');
  await expect(node(page, '굵게한')).toBeVisible();
  expect(await source(page)).toBe(MD.replace('모두 굵게__', '모두 굵게한__'));
});

test('the map keys are not taken while a node is only selected', async ({ page }) => {
  await openMap(page);
  await node(page, '사과').click({ position: { x: 8, y: 8 } });
  await expect(page.locator('[data-key-catcher] .ProseMirror')).toBeFocused();
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+i');
  await page.keyboard.type('새 이름');
  await expect(box(page)).toHaveText('새 이름');
  await expect(box(page).locator('strong, em, b, i')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(node(page, '새 이름')).toBeVisible();
  expect(await source(page)).toBe(MD.replace('사과 <span style="color: Red">빨강</span> 배', '새 이름'));
});
