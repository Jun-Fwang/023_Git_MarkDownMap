import { invoke } from '@tauri-apps/api/core';
import { ask, message } from '@tauri-apps/plugin-dialog';
import { check } from '@tauri-apps/plugin-updater';
import { isDesktop } from '../core/fs';
import { APP_VERSION, openExternal } from './platform';

const TITLE = 'MarkDownMap 업데이트';
const DOWNLOAD_PAGE = 'https://github.com/Jun-Fwang/023_Git_MarkDownMap/releases/latest';

let state: 'idle' | 'checking' | 'downloading' = 'idle';
/** The user asked (도움말 > 업데이트 확인), so every outcome is told, not only a new version. */
let asked = false;

/**
 * Auto update (desktop app only): a few seconds after start, asks GitHub Releases
 * whether a newer version exists. If the user agrees it is downloaded in the
 * background, and installed (the app restarts) once unsaved changes are dealt with.
 * Offline or any other failure is silent then: the app just keeps running.
 * With `manual` the result is always shown, also "up to date" and failures.
 * The portable exe never installs (that would add a second, installed copy):
 * it is not asked at start, and a manual check offers the download page.
 */
export async function checkForUpdate(hasUnsaved: () => string | null, manual = false): Promise<void> {
  if (!isDesktop) {
    if (manual) window.alert(`업데이트 확인은 데스크톱 앱에서만 됩니다. (지금 ${APP_VERSION})`);
    return;
  }
  if (manual) asked = true;
  if (state === 'downloading' && manual) await tell('새 버전을 내려받는 중입니다. 끝나면 설치합니다.');
  if (state !== 'idle') return; // a check under way reads `asked` when it ends
  state = 'checking';
  try {
    await run(hasUnsaved);
  } finally {
    state = 'idle';
    asked = false;
  }
}

const tell = (text: string, kind: 'info' | 'error' = 'info') => message(text, { title: TITLE, kind });

async function run(hasUnsaved: () => string | null): Promise<void> {
  let portable, update;
  try {
    portable = await invoke<boolean>('is_portable');
    if (portable && !asked) return;
    update = await check({ timeout: 15000 });
  } catch (e) {
    // No network, GitHub down, ... — tried again at the next start.
    if (asked) await tell(`업데이트를 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.\n${String(e)}`, 'error');
    return;
  }
  if (!update) {
    if (asked) await tell(`최신 버전을 쓰고 있습니다. (${APP_VERSION})`);
    return;
  }
  if (portable) {
    const open = await ask(
      `새 버전 ${update.version}이(가) 있습니다. (지금 ${update.currentVersion})\n\n` +
        '포터블 실행 파일은 스스로 업데이트하지 않습니다. 내려받는 페이지를 열까요?',
      { title: TITLE, kind: 'info', okLabel: '페이지 열기', cancelLabel: '나중에' },
    );
    if (open) await openExternal(DOWNLOAD_PAGE);
    return;
  }

  const notes = update.body?.trim() ? `\n\n${update.body.trim()}` : '';
  const yes = await ask(
    `새 버전 ${update.version}이(가) 있습니다. (지금 ${update.currentVersion})${notes}\n\n지금 업데이트할까요?`,
    { title: TITLE, kind: 'info', okLabel: '업데이트', cancelLabel: '나중에' },
  );
  if (!yes) return;

  state = 'downloading';
  try {
    await update.download();
  } catch (e) {
    await message(`업데이트를 내려받지 못했습니다.\n${String(e)}`, { title: TITLE, kind: 'error' });
    return;
  }

  // Installing closes the app: unsaved work must be saved or given up first.
  const unsaved = hasUnsaved();
  if (unsaved) {
    const discard = await ask(
      `'${unsaved}'의 변경 내용을 저장하지 않았습니다.\n저장하지 않고 업데이트하면 변경 내용이 사라집니다.`,
      { title: TITLE, kind: 'warning', okLabel: '저장하지 않고 업데이트', cancelLabel: '취소' },
    );
    if (!discard) return; // offered again on the next start
  }
  await update.install(); // runs the installer, which closes and restarts the app
}
