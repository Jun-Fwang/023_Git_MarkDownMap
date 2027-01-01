import type { MemoryTree } from '../fs/memoryFs';
import type { Files, Github, Repo } from './types';

export interface MemoryGithub extends Github {
  /** What tests change: the repository's files (path → text), the connection, the login. */
  remote: { files: Files; repos: Repo[]; online: boolean; approved: boolean; account: string | null };
}

/**
 * A pretend GitHub for the browser demo and tests. A file's text is its own id.
 * The notes are in the folder `dir` of `tree` (the demo's disk), shown as `dirPath`.
 */
export function createMemoryGithub(tree: MemoryTree, dir: string, dirPath: string): MemoryGithub {
  const remote: MemoryGithub['remote'] = {
    files: { 'README.md': '# 내 노트\n', '일기/첫날.md': '# 첫날\n\n- 하나\n- 둘\n- 셋\n' },
    repos: [{ full_name: 'demo/notes', private: true }],
    online: true,
    approved: false,
    account: null,
  };
  const online = () => {
    if (!remote.online) throw 'offline';
    if (!remote.account) throw 'login';
  };
  const root = () => tree[dir] as MemoryTree;
  const list = (node: MemoryTree, prefix = ''): Files =>
    Object.entries(node).reduce<Files>(
      (all, [name, child]) =>
        typeof child === 'string'
          ? { ...all, [prefix + name]: child }
          : { ...all, ...list(child, `${prefix}${name}/`) },
      {},
    );
  /** Puts a file in place, or takes it away (null). */
  const put = (path: string, text: string | null, expected: string | null) => {
    if ((list(root())[path] ?? null) !== expected) return false;
    const names = path.split('/');
    const file = names.pop()!;
    const folder = names.reduce((node, name) => (node[name] ??= {}) as MemoryTree, root());
    if (text === null) delete folder[file];
    else folder[file] = text;
    return true;
  };
  return {
    remote,
    async startLogin() {
      if (!remote.online) throw 'offline';
      return { code: 'DEMO-1234', url: 'https://github.com/login/device', interval: 0.2 };
    },
    async pollLogin() {
      if (!remote.approved) return 'wait';
      remote.account = 'demo';
      return 'done';
    },
    account: async () => remote.account,
    async logout() {
      remote.account = null;
      remote.approved = false;
    },
    async repos() {
      online();
      return remote.repos;
    },
    async folder() {
      const created = !(dir in tree);
      if (created) tree[dir] = {};
      return { path: dirPath, created };
    },
    async head(_repo, etag) {
      online();
      const commit = JSON.stringify(remote.files);
      return commit === etag ? null : { commit, etag: commit };
    },
    async tree(_repo, commit) {
      online();
      return { files: JSON.parse(commit) as Files, skipped: [] };
    },
    notes: () => ({
      local: async () => list(root()),
      async remoteText(id) {
        online();
        return id;
      },
      localText: async (path) => list(root())[path],
      async receive(path, id, expected) {
        online();
        return put(path, id, expected);
      },
      write: async (path, content, expected) => put(path, content, expected),
      trash: async (path, expected) => put(path, null, expected),
    }),
  };
}
