import { receive, type Received } from './receive';
import type { Change, Files, Github, NotesHost } from './types';

/** A notes folder and its repository, as far as this computer knows. */
export interface Notes {
  repo: string;
  host: NotesHost;
  /** What each file was when both sides last agreed. */
  base: Files;
  etag: string | null;
  /** The newest commit seen, and its notes. */
  commit: string | null;
  remote: Files;
  /**
   * Commits that `commit` came after. GitHub can answer with one of them for a moment after
   * a newer one was made; taking it for news would put old text back.
   */
  past: Set<string>;
  /** What was left to the user when last received. */
  left: Received | null;
  /** Deleted here, still on GitHub: to be asked about. */
  gone: string[];
  /** Deletions the user agreed to, with the content they are about. */
  drop: Files;
  /** Files too large to send. */
  tooBig: string[];
}

export const newNotes = (repo: string, host: NotesHost, base: Files): Notes => ({
  repo,
  host,
  base,
  etag: null,
  commit: null,
  remote: {},
  past: new Set(),
  left: null,
  gone: [],
  drop: {},
  tooBig: [],
});

/** A commit holds at most this much, so that a large first time gets on in steps. */
const MAX_TEXTS = 200;
const MAX_PICTURES = 30;
/** How often a commit made elsewhere at the same moment is received before sending again. */
const TRIES = 3;

/** What changed here only. A file changed on both sides is first received (merged or asked about). */
export function outgoing(base: Files, local: Files, remote: Files) {
  const changed: Change[] = [];
  const gone: string[] = [];
  for (const path of [...new Set([...Object.keys(local), ...Object.keys(base)])].sort()) {
    const [was, here, there] = [base[path], local[path], remote[path]];
    if (here === was || there !== was) continue;
    if (here === undefined) gone.push(path);
    else changed.push({ path, id: here });
  }
  return { changed, gone };
}

/** How many files here are not on GitHub as they are, also when GitHub cannot be asked. */
export async function countUnsent({ host, base }: Notes): Promise<number> {
  const local = await host.local();
  return [...new Set([...Object.keys(local), ...Object.keys(base)])].filter((p) => local[p] !== base[p]).length;
}

export function commitMessage(changes: Change[], remote: Files): string {
  const lines = changes.map(({ path, id }) => `${path} ${id === null ? '삭제' : path in remote ? '고침' : '추가'}`);
  return lines.length === 1 ? lines[0] : `노트 ${lines.length}개 바꿈\n\n${lines.join('\n')}`;
}

/** Sends what changed here. False: GitHub or a file here changed meanwhile, look again. */
async function send(n: Notes, sent: string[]): Promise<boolean> {
  const { changed, gone } = outgoing(n.base, await n.host.local(), n.remote);
  // Only the case of the name changed: for Windows it is the same file, so nothing is lost.
  const renamed = new Set(changed.map((c) => c.path.toLowerCase()));
  const agreed = gone.filter((p) => n.drop[p] === n.base[p] || renamed.has(p.toLowerCase()));
  n.gone = gone.filter((p) => !agreed.includes(p));
  n.tooBig = [];

  const texts = changed.filter((c) => /\.(md|markdown)$/i.test(c.path));
  const pictures = changed.filter((c) => !texts.includes(c));
  // Deletions go last, after the files that may have taken their place.
  const notes = [...texts, ...agreed.map((path): Change => ({ path, id: null }))];
  while (notes.length || pictures.length) {
    const batch = [...pictures.splice(0, MAX_PICTURES), ...notes.splice(0, MAX_TEXTS)];
    const { commit, too_big } = await n.host.send(n.commit!, batch, commitMessage(batch, n.remote));
    if (commit === null) return false;
    n.tooBig.push(...too_big);
    if (commit !== n.commit) {
      n.past.add(n.commit!);
      n.commit = commit;
    }
    for (const { path, id } of batch) {
      if (too_big.includes(path)) continue;
      if (id === null) {
        delete n.base[path];
        delete n.remote[path];
        delete n.drop[path];
      } else n.base[path] = n.remote[path] = id;
      sent.push(path);
    }
  }
  return true;
}

export interface Synced {
  /** Everything received, if there was something new to look at. */
  got: Received[];
  /** Notes on GitHub whose names Windows cannot hold. */
  skipped: string[];
  sent: string[];
}

/**
 * Receives what is new on GitHub, then sends what changed here (PRD C-24, C-25). Nothing is
 * queued: what differs from `base` is what is left to do, also after a failure or a restart.
 * `n` is kept up to date in place, also when this throws half way.
 */
export async function sync(github: Pick<Github, 'head' | 'tree'>, n: Notes): Promise<Synced> {
  const result: Synced = { got: [], skipped: [], sent: [] };
  for (let i = 0; i < TRIES; i++) {
    const head = await github.head(n.repo, n.etag);
    if (head && !n.past.has(head.commit)) {
      if (head.commit !== n.commit || n.etag === null) {
        const tree = await github.tree(n.repo, head.commit);
        if (n.commit !== null && n.commit !== head.commit) n.past.add(n.commit);
        n.commit = head.commit;
        n.remote = tree.files;
        n.etag = null; // until everything was received
        n.left = await receive(n.host, n.base, tree.files);
        result.got.push(n.left);
        result.skipped = tree.skipped;
      }
      // Something could not be done now: look at everything again next time.
      n.etag = n.left?.failed.length ? null : head.etag;
    }
    if (n.commit === null || (await send(n, result.sent))) break;
  }
  return result;
}

/** Asks about files deleted here: also on GitHub, or back here? Null: another time. */
export async function decideGone(n: Notes, ask: (paths: string[]) => Promise<boolean | null>) {
  if (!n.gone.length) return;
  const yes = await ask(n.gone);
  if (yes === null) return;
  for (const path of n.gone) {
    if (yes) n.drop[path] = n.base[path];
    else await n.host.receive(path, n.base[path], null);
  }
  n.gone = [];
}
