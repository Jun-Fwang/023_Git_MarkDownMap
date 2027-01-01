import { useCallback, useEffect, useRef, useState } from 'react';
import { joinPath } from '../core/fs';
import { github } from '../core/github';
import { decide, receive, type Received } from '../core/github/receive';
import type { Files, NotesHost } from '../core/github/types';
import type { Chunk } from '../core/merge/merge';
import type { MenuDef } from './MenuBar';
import { githubError } from './githubText';
import { askYesNo } from './platform';

/** How often GitHub is asked while the window is on screen. "Nothing new" costs no quota. */
const EVERY_MS = 60_000;
/** Coming back to the window asks at once, but not again and again. */
const AGAIN_MS = 5_000;

const REPO_KEY = 'markdownmap.github.repo';
/** What each file was when this computer and GitHub last agreed, per repository. */
const baseKey = (repo: string) => `markdownmap.github.base:${repo}`;

const recallBase = (repo: string): Files => {
  try {
    return JSON.parse(localStorage.getItem(baseKey(repo)) ?? '{}') as Files;
  } catch {
    return {};
  }
};
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered: differing files are asked about next time.
  }
};

interface Link {
  repo: string;
  folder: string;
  host: NotesHost;
  base: Files;
  etag: string | null;
  /** The notes on GitHub when last looked, and what was left for the user then. */
  remote: Files;
  left: Received | null;
}

interface GithubOptions {
  notify: (text: string) => void;
  askConflicts: (name: string, chunks: Chunk[]) => Promise<string | null>;
  /** Files of the notes folder changed on disk. */
  onReceived: () => void;
  showFolder: (folder: string) => void;
  /** Runs `job` while no save of the file at `path` is going on. */
  inTurn: (path: string, job: () => Promise<boolean>) => Promise<boolean>;
}

type Phase = { at: 'busy' } | { at: 'ok'; time: string } | { at: 'failed'; code: string };

const toDecide = (left: Received | null) =>
  left ? left.conflicts.length + left.pictures.length + left.deleted.length : 0;

/** Receives notes from a GitHub repository into the app's own folder (PRD C-24). */
export function useGithub(options: GithubOptions) {
  const opts = useRef(options);
  useEffect(() => {
    opts.current = options;
  });
  const link = useRef<Link | null>(null);
  const [repo, setRepo] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ at: 'busy' });
  const [waiting, setWaiting] = useState(0);
  const [loginOpen, setLoginOpen] = useState(false);
  /** One receive or question at a time. */
  const running = useRef(false);
  const lastCheck = useRef(0);

  /** Does one thing with the notes; false when something else is going on. */
  const exclusively = useCallback(async (job: (l: Link) => Promise<void>, quiet = false) => {
    const l = link.current;
    if (!l || running.current) return false;
    running.current = true;
    if (!quiet) setPhase({ at: 'busy' });
    try {
      await job(l);
      if (link.current === l) {
        const time = new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
        setPhase({ at: 'ok', time });
      }
    } catch (err) {
      if (link.current === l) setPhase({ at: 'failed', code: String(err) });
    } finally {
      running.current = false;
      remember(baseKey(l.repo), JSON.stringify(l.base));
      if (link.current === l) setWaiting(toDecide(l.left));
    }
    return true;
  }, []);

  /** `quiet`: the regular look, without a word unless something comes. */
  const check = useCallback(
    (quiet = false) =>
      exclusively(async (l) => {
        lastCheck.current = Date.now();
        const head = await github.head(l.repo, l.etag);
        if (!head) return;
        const tree = await github.tree(l.repo, head.commit);
        l.remote = tree.files;
        // Files received before a failure are on disk too.
        const got = await receive(l.host, l.base, tree.files).finally(() => opts.current.onReceived());
        l.left = got;
        // Something could not be done now: look at everything again next time.
        l.etag = got.failed.length ? null : head.etag;
        const said = [
          got.updated.length && `새 내용 ${got.updated.length}개를 받았습니다`,
          got.merged.length && `${got.merged.length}개는 내 수정과 합쳤습니다`,
          tree.skipped.length && `이름 때문에 Windows에 둘 수 없는 파일 ${tree.skipped.length}개는 건너뛰었습니다`,
        ].filter(Boolean);
        if (said.length) opts.current.notify(`GitHub: ${said.join(', ')}`);
      }, quiet),
    [exclusively],
  );

  /** Asks about the files that were left to the user. */
  const review = useCallback(
    () =>
      exclusively(async (l) => {
        if (!l.left) return;
        l.etag = null; // what stays open is found again by the next check
        await decide(l.host, l.base, l.remote, l.left, {
          conflict: (path, chunks) => opts.current.askConflicts(path, chunks),
          picture: (path) =>
            askYesNo(
              `'${path}' 사진이 이 PC와 GitHub에서 모두 바뀌었습니다.\nGitHub의 사진으로 바꿀까요? (이 PC의 사진은 휴지통으로 갑니다)`,
              'GitHub 사진으로',
              '내 사진 그대로',
            ),
          deleted: (paths) =>
            askYesNo(
              `GitHub에서 지워진 파일 ${paths.length}개가 이 PC에 남아 있습니다.\n\n${paths.slice(0, 10).join('\n')}` +
                `${paths.length > 10 ? '\n…' : ''}\n\n이 PC에서도 휴지통으로 옮길까요?`,
              '휴지통으로',
              '남겨 두기',
            ),
        }).finally(() => opts.current.onReceived());
        l.left = null;
      }).then((done) => void (done && check())),
    [exclusively, check],
  );

  const open = useCallback(async (name: string) => {
    const folder = await github.folder(name);
    const notes = github.notes(name, folder.path);
    const at = (path: string) => path.split('/').reduce(joinPath, folder.path);
    const host: NotesHost = {
      ...notes,
      receive: (path, id, was) => opts.current.inTurn(at(path), () => notes.receive(path, id, was)),
      write: (path, content, was) => opts.current.inTurn(at(path), () => notes.write(path, content, was)),
      trash: (path, was) => opts.current.inTurn(at(path), () => notes.trash(path, was)),
    };
    // The whole folder is gone: start over instead of taking every file for deleted.
    const base = folder.created ? {} : recallBase(name);
    link.current = { repo: name, folder: folder.path, host, base, etag: null, remote: {}, left: null };
    setRepo(name);
    setWaiting(0);
    return folder.path;
  }, []);

  // Connected earlier on this computer: go on.
  useEffect(() => {
    void (async () => {
      const name = localStorage.getItem(REPO_KEY);
      if (!name || (await github.account()) === null || link.current) return;
      await open(name);
      await check();
    })().catch((err) => console.warn('GitHub 연결을 이어 가지 못했습니다', err));
  }, [open, check]);

  useEffect(() => {
    const again = (after: number) => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck.current >= after) void check(true);
    };
    const timer = setInterval(() => again(EVERY_MS - 1000), EVERY_MS / 4);
    const back = () => again(AGAIN_MS);
    window.addEventListener('focus', back);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', back);
    };
  }, [check]);

  const closeLogin = useCallback(() => setLoginOpen(false), []);
  const connect = useCallback(
    async (name: string) => {
      setLoginOpen(false);
      try {
        const folder = await open(name);
        remember(REPO_KEY, name);
        opts.current.showFolder(folder);
        await check();
      } catch (err) {
        opts.current.notify(`GitHub 노트 폴더를 열지 못했습니다: ${githubError(err)}`);
      }
    },
    [open, check],
  );
  const logout = async () => {
    try {
      await github.logout();
    } catch (err) {
      opts.current.notify(`로그아웃하지 못했습니다: ${githubError(err)}`);
      return;
    }
    link.current = null;
    localStorage.removeItem(REPO_KEY);
    setRepo(null);
    setWaiting(0);
    opts.current.notify('GitHub에서 로그아웃했습니다. 받은 노트는 이 PC에 그대로 있습니다');
  };

  const login = () => setLoginOpen(true);
  const menu: MenuDef['items'] = repo
    ? [
        { label: `연결됨: ${repo}`, run: () => {}, disabled: true },
        null,
        { label: '노트 폴더 열기', run: () => link.current && opts.current.showFolder(link.current.folder) },
        { label: '지금 받기', run: () => void check() },
        ...(waiting ? [{ label: `확인할 파일 ${waiting}개…`, run: () => void review() }] : []),
        null,
        { label: '로그아웃', run: () => void logout() },
      ]
    : [{ label: 'GitHub 연결…', run: login }];

  let status: { label: string; title: string; run: () => void; attention?: boolean } | null = null;
  const only = '받기만 합니다: 이 PC에서 고친 내용은 아직 GitHub에 올라가지 않습니다.';
  if (repo) {
    if (phase.at === 'failed' && phase.code === 'login')
      status = { label: 'GitHub 다시 로그인', title: githubError('login'), run: login, attention: true };
    else if (waiting && phase.at !== 'busy')
      status = {
        label: `GitHub: 확인할 파일 ${waiting}개`,
        title: '양쪽에서 바뀌었거나 GitHub에서 지워진 파일이 있습니다. 눌러서 고르세요.',
        run: () => void review(),
        attention: true,
      };
    else if (phase.at === 'busy') status = { label: 'GitHub 확인 중…', title: only, run: () => {} };
    else if (phase.at === 'failed')
      status = {
        label: phase.code === 'offline' ? 'GitHub 오프라인' : 'GitHub 오류',
        title: `${githubError(phase.code)} 눌러서 다시 확인`,
        run: () => void check(),
      };
    else
      status = {
        label: `GitHub ${phase.time}`,
        title: `마지막으로 확인한 시각. 눌러서 지금 받기\n${only}`,
        run: () => void check(),
      };
  }
  return { menu, status, loginOpen, closeLogin, connect, review };
}
