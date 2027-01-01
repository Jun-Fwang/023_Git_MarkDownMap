import { message } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { isDesktop } from '../core/fs';

export type FileDropEvent =
  { type: 'enter' } | { type: 'leave' } | { type: 'drop'; paths: string[]; x: number; y: number };

/**
 * Files/folders dragged in from Windows Explorer (desktop app only). Tauri adds
 * dropped paths to the file-system scope itself, so they can be read right away.
 * Returns a cleanup function.
 */
export function listenFileDrop(handler: (event: FileDropEvent) => void): () => void {
  if (!isDesktop) return () => {};
  const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (payload.type === 'enter') handler({ type: 'enter' });
    else if (payload.type === 'leave') handler({ type: 'leave' });
    else if (payload.type === 'drop') {
      // Screen pixels → page pixels (display scaling and the window's zoom).
      const at = payload.position;
      handler({ type: 'drop', paths: payload.paths, x: at.x / devicePixelRatio, y: at.y / devicePixelRatio });
    }
  });
  return () => void unlisten.then((fn) => fn());
}

/** Opens an http(s) link in the system browser instead of inside the app window. */
export async function openExternal(url: string) {
  if (isDesktop) await openUrl(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

export type UnsavedChoice = 'save' | 'discard' | 'cancel';

/**
 * Asks what to do with unsaved changes: save, throw away, or stay.
 * The browser demo only has a two-button confirm, so it offers discard / cancel.
 */
export async function askUnsaved(fileName: string): Promise<UnsavedChoice> {
  const unsaved = `'${fileName}'의 변경 내용을 저장하지 않았습니다.`;
  if (!isDesktop) return window.confirm(`${unsaved}\n저장하지 않고 계속할까요?`) ? 'discard' : 'cancel';
  const text = `${unsaved}\n저장할까요?`;
  const labels = { yes: '저장', no: '저장하지 않음', cancel: '취소' };
  const result = await message(text, { title: 'MarkDownMap', kind: 'warning', buttons: labels });
  // Custom buttons report their label; some platforms report the default key instead.
  if (result === labels.yes || result === 'Yes') return 'save';
  if (result === labels.no || result === 'No') return 'discard';
  return 'cancel';
}

export type OutsideChoice = 'mine' | 'theirs' | 'cancel';

/**
 * Asks before saving over a file that another program changed (PRD C-21).
 * The browser demo only has a two-button confirm, so it offers mine / cancel.
 */
export async function askOverwrite(fileName: string): Promise<OutsideChoice> {
  const changed = `'${fileName}' 파일이 밖에서 바뀌었습니다.`;
  if (!isDesktop) return window.confirm(`${changed}\n내 내용으로 덮어쓸까요?`) ? 'mine' : 'cancel';
  const text = `${changed}\n내 내용으로 저장하면 밖에서 바꾼 내용이 파일에서 사라집니다.`;
  const labels = { yes: '내 내용으로 저장', no: '바깥 내용 불러오기', cancel: '취소' };
  const result = await message(text, { title: 'MarkDownMap', kind: 'warning', buttons: labels });
  if (result === labels.yes || result === 'Yes') return 'mine';
  if (result === labels.no || result === 'No') return 'theirs';
  return 'cancel';
}

export function setWindowTitle(title: string) {
  document.title = title;
  if (isDesktop) void getCurrentWindow().setTitle(title);
}

/**
 * Asks before the window closes while `isDirty()` is true; "save" runs `saveAll`
 * and keeps the window open if that does not finish (a Save As was cancelled, a write failed).
 * Returns a cleanup function.
 */
export function guardWindowClose(
  isDirty: () => boolean,
  fileName: () => string,
  saveAll: () => Promise<boolean>,
): () => void {
  if (!isDesktop) {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty()) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }
  const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
    if (!isDirty()) return;
    const choice = await askUnsaved(fileName());
    if (choice === 'cancel' || (choice === 'save' && !(await saveAll()))) event.preventDefault();
  });
  return () => void unlisten.then((fn) => fn());
}
