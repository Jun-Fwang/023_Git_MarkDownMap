import { message } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { version } from '../../package.json';
import { isDesktop } from '../core/fs';

export const APP_VERSION = version;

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

/** Asks before saving a text that Ctrl+Z took another program's changes out of (PRD C-22). */
export async function askWithoutOutside(fileName: string): Promise<boolean> {
  const text =
    `'${fileName}' 에서 바깥 수정을 Ctrl+Z로 되돌린 상태입니다.\n` +
    '이대로 저장하면 파일에서도 그 수정이 사라집니다. 저장할까요?';
  if (!isDesktop) return window.confirm(text);
  const labels = { ok: '이대로 저장', cancel: '취소' };
  const result = await message(text, { title: 'MarkDownMap', kind: 'warning', buttons: labels });
  return result === labels.ok || result === 'Ok';
}

/** A yes/no question of the system; null when it was closed without an answer. */
export async function askYesNo(text: string, yes: string, no: string): Promise<boolean | null> {
  if (!isDesktop) return window.confirm(text);
  const buttons = { yes, no, cancel: '나중에' };
  const result = await message(text, { title: 'MarkDownMap', kind: 'info', buttons });
  if (result === yes || result === 'Yes') return true;
  return result === no || result === 'No' ? false : null;
}

/** Title bar: the open file, then the program and its version (PRD C-23). */
export function setWindowTitle(fileLabel: string | null) {
  const program = `MarkDownMap ${APP_VERSION}`;
  const title = fileLabel ? `${fileLabel} — ${program}` : program;
  document.title = title;
  if (isDesktop) void getCurrentWindow().setTitle(title);
}

/**
 * Asks before the window closes while `isDirty()` is true; "save" runs `saveAll`
 * and keeps the window open if that does not finish (a Save As was cancelled, a write failed).
 * `finish` runs last, when the window is about to close. Returns a cleanup function.
 */
export function guardWindowClose(
  isDirty: () => boolean,
  fileName: () => string,
  saveAll: () => Promise<boolean>,
  finish: () => Promise<void>,
): () => void {
  if (!isDesktop) {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty()) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }
  const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
    if (isDirty()) {
      const choice = await askUnsaved(fileName());
      if (choice === 'cancel' || (choice === 'save' && !(await saveAll()))) return event.preventDefault();
    }
    await finish();
  });
  return () => void unlisten.then((fn) => fn());
}
