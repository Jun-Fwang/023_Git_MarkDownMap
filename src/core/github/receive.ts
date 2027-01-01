import { splitLineEndings, withLineEndings } from '../fs/lineEndings';
import { conflictsIn, joinChunks, mergeDocs, type Chunk } from '../merge/merge';
import type { Files, NotesHost } from './types';

export interface Received {
  /** Files that were new or changed on GitHub and are here now. */
  updated: string[];
  /** Changed on both sides, in different lines: both changes are in the file here. */
  merged: string[];
  /** For the user to decide; nothing was done with them. */
  conflicts: string[];
  /** Pictures changed on both sides. */
  pictures: string[];
  /** Deleted on GitHub, unchanged here. */
  deleted: string[];
  /** Files that could not be handled now (being written, locked). */
  failed: string[];
}

/** These stop everything; any other failure is about one file. */
const STOPS = ['offline', 'login', 'access', 'limit'];
const PARALLEL = 6;

const isText = (path: string) => /\.(md|markdown)$/i.test(path);

type Merge = { chunks: Chunk[]; finish: (text: string) => string };

/** Three-way merge of a note: what both sides started from, the file here, the one on GitHub. */
async function mergeNote(host: NotesHost, path: string, baseId: string | undefined, remoteId: string): Promise<Merge> {
  const mine = splitLineEndings(await host.localText(path));
  const theirs = splitLineEndings(await host.remoteText(remoteId));
  // The start may be gone from GitHub (rewritten history): then every difference is asked about.
  const base =
    baseId !== undefined
      ? await host.remoteText(baseId).catch((err) => {
          if (String(err) !== 'access') throw err;
          return '';
        })
      : '';
  return {
    chunks: mergeDocs(splitLineEndings(base).text, mine.text, theirs.text),
    finish: (text) => withLineEndings(text, mine.eol, mine.bom),
  };
}

/**
 * Brings the notes folder up to `remote` (PRD C-24). `base` is what each file was when the
 * two sides last agreed, and is kept up to date in place, also when this stops half way.
 * Changes made here stay: they are merged, or left for the user to decide.
 */
export async function receive(host: NotesHost, base: Files, remote: Files): Promise<Received> {
  const result: Received = { updated: [], merged: [], conflicts: [], pictures: [], deleted: [], failed: [] };
  const local = await host.local();

  const one = async (path: string) => {
    const [was, here, there] = [base[path], local[path], remote[path]];
    if (there === undefined) {
      if (was === undefined) return; // only here: a new note
      if (here === was) result.deleted.push(path);
      else delete base[path]; // gone on both sides, or changed here: that one stays
      return;
    }
    if (here === there) {
      base[path] = there;
      return;
    }
    if (there === was) return; // changed or deleted here only
    if (here === undefined || here === was) {
      // New there, changed there, or deleted here but changed there since: a change wins over a deletion.
      if (await host.receive(path, there, here ?? null)) {
        base[path] = there;
        result.updated.push(path);
      } else result.failed.push(path);
      return;
    }
    if (!isText(path)) {
      result.pictures.push(path);
      return;
    }
    const { chunks, finish } = await mergeNote(host, path, was, there);
    if (conflictsIn(chunks)) {
      result.conflicts.push(path);
    } else if (await host.write(path, finish(joinChunks(chunks)), here)) {
      base[path] = there;
      result.merged.push(path);
    } else result.failed.push(path);
  };

  const paths = [...new Set([...Object.keys(remote), ...Object.keys(base)])].sort();
  let stop: unknown;
  const worker = async () => {
    for (let path = paths.shift(); path !== undefined && stop === undefined; path = paths.shift()) {
      try {
        await one(path);
      } catch (err) {
        if (STOPS.includes(String(err))) stop = err;
        else result.failed.push(path);
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (stop !== undefined) throw stop;
  for (const list of Object.values(result) as string[][]) list.sort();
  return result;
}

/** What the user is asked; null or 'later' leaves the file for another time. */
export interface Questions {
  /** The merged text. */
  conflict(path: string, chunks: Chunk[]): Promise<string | null>;
  /** Use GitHub's picture (the one here goes to the Recycle Bin)? */
  picture(path: string): Promise<boolean | null>;
  /** Move the files deleted on GitHub to the Recycle Bin here too? No: they are sent again. */
  deleted(paths: string[]): Promise<boolean | null>;
}

/** Asks about the files `receive` left to the user, and does what they say. */
export async function decide(host: NotesHost, base: Files, remote: Files, left: Received, ask: Questions) {
  if (left.deleted.length) {
    const yes = await ask.deleted(left.deleted);
    for (const path of yes === null ? [] : left.deleted) {
      if (!yes || (await host.trash(path, base[path]))) delete base[path]; // kept: a new note
    }
  }
  for (const path of left.conflicts) {
    const here = (await host.local())[path];
    if (here === undefined) continue;
    const { chunks, finish } = await mergeNote(host, path, base[path], remote[path]);
    const text = conflictsIn(chunks) ? await ask.conflict(path, chunks) : joinChunks(chunks);
    if (text !== null && (await host.write(path, finish(text), here))) base[path] = remote[path];
  }
  for (const path of left.pictures) {
    const yes = await ask.picture(path);
    if (yes === null) continue;
    if (yes) {
      const here = (await host.local())[path];
      if (here !== undefined && !(await host.trash(path, here))) continue;
      if (!(await host.receive(path, remote[path], null))) continue;
    }
    base[path] = remote[path];
  }
}
