import { invoke } from '@tauri-apps/api/core';
import { fileSystem } from '../fs';
import { joinPath } from '../fs/paths';
import type { Github } from './types';

/** Commands of src-tauri/src/github.rs. The login never comes here. */
export const tauriGithub: Github = {
  startLogin: () => invoke('gh_login_start'),
  pollLogin: () => invoke('gh_login_poll'),
  account: () => invoke('gh_account'),
  logout: () => invoke('gh_logout'),
  repos: () => invoke('gh_repos'),
  folder: (repo) => invoke('gh_folder', { repo }),
  head: (repo, etag) => invoke('gh_head', { repo, etag }),
  tree: (repo, commit) => invoke('gh_tree', { repo, commit }),
  notes: (repo, folder) => ({
    local: () => invoke('notes_list', { repo }),
    remoteText: async (sha) =>
      new TextDecoder('utf-8', { ignoreBOM: true }).decode(await invoke<ArrayBuffer>('gh_blob', { repo, sha })),
    localText: (path) => fileSystem.readTextFile(path.split('/').reduce(joinPath, folder)),
    receive: (path, sha, expected) => invoke('notes_receive', { repo, path, sha, expected }),
    write: (path, content, expected) => invoke('notes_write', { repo, path, content, expected }),
    trash: (path, expected) => invoke('notes_trash', { repo, path, expected }),
    send: (parent, changes, message) => invoke('notes_send', { repo, parent, changes, message }),
  }),
};
