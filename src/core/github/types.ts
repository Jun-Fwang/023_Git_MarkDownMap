/** Path in the repository (`폴더/메모.md`) → git id of its content. */
export type Files = Record<string, string>;

export interface Repo {
  full_name: string;
  private: boolean;
}

/** `slower`: ask less often. */
export type LoginState = 'done' | 'wait' | 'slower' | 'expired' | 'denied';

/**
 * GitHub and the notes folder as the app uses them (PRD C-24). The desktop app does all
 * of it in Rust, which alone holds the login; the browser demo uses an in-memory one.
 * Failures are thrown as strings: `offline`, `login`, `access`, `limit`, or a message.
 */
export interface Github {
  /** Starts a login: the code to enter at `url`, asked about every `interval` seconds. */
  startLogin(): Promise<{ code: string; url: string; interval: number }>;
  pollLogin(): Promise<LoginState>;
  /** The account logged in on this computer, or null. */
  account(): Promise<string | null>;
  logout(): Promise<void>;
  /** The repositories this app was given access to. */
  repos(): Promise<Repo[]>;
  /** The notes folder of a repository on this computer; `created` when it was not there. */
  folder(repo: string): Promise<{ path: string; created: boolean }>;
  /** The newest commit; null while it is still the one `etag` came with. */
  head(repo: string, etag: string | null): Promise<{ commit: string; etag: string | null } | null>;
  /** The notes of a commit; `skipped` have names Windows cannot hold. */
  tree(repo: string, commit: string): Promise<{ files: Files; skipped: string[] }>;
  notes(repo: string, folder: string): NotesHost;
}

/**
 * The notes of one repository. What changes a file here does so only while it is still
 * `expected` (null: not there), and says false otherwise.
 */
export interface NotesHost {
  local(): Promise<Files>;
  /** Content with this git id, from GitHub. */
  remoteText(id: string): Promise<string>;
  localText(path: string): Promise<string>;
  receive(path: string, id: string, expected: string | null): Promise<boolean>;
  write(path: string, content: string, expected: string): Promise<boolean>;
  /** Moves the file to the Recycle Bin. */
  trash(path: string, expected: string): Promise<boolean>;
}
