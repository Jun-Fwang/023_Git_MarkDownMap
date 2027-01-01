import type { TextEdit } from '../treeOps/treeOps';
import { splitLineEndings, type LineEnding } from './lineEndings';
import type { FileSystem } from './types';

/** What a file on disk holds now (`\n` text), or that it is not there any more. */
export type OnDisk = { gone: true } | { gone?: false; text: string; eol: LineEnding; bom: boolean };

/** Another program may still be writing: a change counts once it reads the same twice. */
const SETTLE_MS = 200;

async function readOnce(fs: FileSystem, path: string): Promise<OnDisk> {
  if ((await fs.stamp(path)) === null) return { gone: true };
  try {
    return splitLineEndings(await fs.readTextFile(path));
  } catch (err) {
    if ((await fs.stamp(path)) === null) return { gone: true }; // deleted in between
    throw err;
  }
}

/**
 * Reads a file that other programs may change. The text the app knows is returned at
 * once; anything else is read again a moment later, and is null while it still changes
 * (programs empty a file before writing it, or delete it and put a new one in its place).
 */
export async function readSettled(
  fs: FileSystem,
  path: string,
  known: string,
  settleMs = SETTLE_MS,
): Promise<OnDisk | null> {
  const first = await readOnce(fs, path);
  if (!first.gone && first.text === known) return first;
  await new Promise((r) => setTimeout(r, settleMs));
  const second = await readOnce(fs, path);
  if (first.gone || second.gone) return first.gone && second.gone ? second : null;
  return first.text === second.text ? second : null;
}

/** The one edit that turns `from` into `to`, leaving the same start and end alone. */
export function replaceEdit(from: string, to: string): TextEdit {
  const most = Math.min(from.length, to.length);
  let start = 0;
  while (start < most && from[start] === to[start]) start++;
  let end = 0;
  while (end < most - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}
