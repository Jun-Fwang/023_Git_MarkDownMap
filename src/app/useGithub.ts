import { useCallback, useEffect, useRef, useState } from 'react';
import { joinPath } from '../core/fs';
import { github } from '../core/github';
import { decide } from '../core/github/receive';
import { countUnsent, decideGone, newNotes, sync, type Notes } from '../core/github/sync';
import type { Files, NotesHost } from '../core/github/types';
import type { Chunk } from '../core/merge/merge';
import type { MenuDef } from './MenuBar';
import { githubError } from './githubText';
import { askYesNo } from './platform';

/** How often GitHub is asked while the window is on screen. "Nothing new" costs no quota. */
const EVERY_MS = 60_000;
/** Coming back to the window asks at once, but not again and again. */
const AGAIN_MS = 5_000;
/** Saves this close together (a picture and its note, all files) go in one commit. */
const AFTER_SAVE_MS = 1_000;
/** Closing the window waits at most this long for what was just saved. */
const CLOSING_MS = 5_000;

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

const some = (paths: string[]) => paths.slice(0, 10).join('\n') + (paths.length > 10 ? '\n…' : '');

interface Link extends Notes {
  folder: string;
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

type Phase =
  | { at: 'busy' }
  | { at: 'ok'; time: string; sent: boolean; tooBig: string[] }
  | { at: 'failed'; code: string; unsent: number };

const toDecide = ({ left, gone }: Notes) =>
  gone.length + (left ? left.conflicts.length + left.pictures.length + left.deleted.length : 0);

const slashes = (path: string) => path.replaceAll('\\', '/').toLowerCase();

/** Keeps the app's own notes folder and a GitHub repository the same (PRD C-24, C-25). */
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
  /** One round or question at a time. */
  const running = useRef(false);
  const lastCheck = useRef(0);
  /** Something was saved that no round has looked at yet. */
  const saved = useRef(false);

  /** Does one thing with the notes; false when something else is going on. */
  const exclusively = useCallback(async (job: (l: Link) => Promise<boolean | void>, quiet = false) => {
    const l = link.current;
    if (!l || running.current) return false;
    running.current = true;
    if (!quiet) setPhase({ at: 'busy' });
    try {
      const sent = !!(await job(l));
      if (link.current === l) {
        const time = new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
        setPhase({ at: 'ok', time, sent, tooBig: l.tooBig });
      }
    } catch (err) {
      const unsent = await countUnsent(l).catch(() => 0);
      if (link.current === l) setPhase({ at: 'failed', code: String(err), unsent });
    } finally {
      running.current = false;
      remember(baseKey(l.repo), JSON.stringify(l.base));
      if (link.current === l) setWaiting(toDecide(l));
    }
    return true;
  }, []);

  /** Receives and sends. `quiet`: without a word unless something comes. */
  const check = useCallback(
    (quiet = false) =>
      exclusively(async (l) => {
        lastCheck.current = Date.now();
        saved.current = false;
        const before = l.base;
        l.base = { ...before };
        const { got, skipped, sent } = await sync(github, l).finally(() => {
          // What was received before a failure is on disk too.
          if (JSON.stringify(before) !== JSON.stringify(l.base)) opts.current.onReceived();
        });
        const count = (what: 'updated' | 'merged') => new Set(got.flatMap((g) => g[what])).size;
        const said = [
          count('updated') && `새 내용 ${count('updated')}개를 받았습니다`,
          count('merged') && `${count('merged')}개는 내 수정과 합쳤습니다`,
          skipped.length && `이름 때문에 Windows에 둘 수 없는 파일 ${skipped.length}개는 건너뛰었습니다`,
        ].filter(Boolean);
        if (said.length) opts.current.notify(`GitHub: ${said.join(', ')}`);
        return sent.length > 0;
      }, quiet),
    [exclusively],
  );

  /** Asks about the files that were left to the user. */
  const review = useCallback(
    () =>
      exclusively(async (l) => {
        await decideGone(l, (paths) =>
          askYesNo(
            `이 PC에서 지운 파일 ${paths.length}개가 GitHub에 남아 있습니다.\n\n${some(paths)}\n\n` +
              'GitHub에서도 지울까요? (지운 뒤에도 GitHub의 커밋 기록에서 찾을 수 있습니다)',
            'GitHub에서도 지우기',
            '이 PC에 되살리기',
          ),
        ).finally(() => opts.current.onReceived());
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
              `GitHub에서 지워진 파일 ${paths.length}개가 이 PC에 남아 있습니다.\n\n${some(paths)}\n\n` +
                '이 PC에서도 휴지통으로 옮길까요? (남겨 두면 GitHub에 다시 올립니다)',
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
    link.current = { ...newNotes(name, host, base), folder: folder.path };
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

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  /** A file was saved: sent soon, if it is one of the notes. */
  const onSaved = useCallback(
    (path: string) => {
      const l = link.current;
      if (!l || !slashes(path).startsWith(`${slashes(l.folder)}/`)) return;
      saved.current = true;
      const go = () => {
        if (!saved.current) return;
        if (running.current) timer.current = setTimeout(go, AFTER_SAVE_MS);
        else void check(true);
      };
      clearTimeout(timer.current);
      timer.current = setTimeout(go, AFTER_SAVE_MS);
    },
    [check],
  );
  /** Before the window closes: what was just saved is sent, unless that takes long (then next time). */
  const finish = useCallback(async () => {
    if (!link.current || !(saved.current || running.current)) return;
    opts.current.notify('GitHub에 올리고 닫습니다…');
    const until = Date.now() + CLOSING_MS;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    while (running.current && Date.now() < until) await wait(50);
    if (saved.current) await Promise.race([check(true), wait(until - Date.now())]);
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
        { label: '지금 맞추기 (받고 올리기)', run: () => void check() },
        ...(waiting ? [{ label: `확인할 파일 ${waiting}개…`, run: () => void review() }] : []),
        null,
        { label: '로그아웃', run: () => void logout() },
      ]
    : [{ label: 'GitHub 연결…', run: login }];

  let status: { label: string; title: string; run: () => void; attention?: boolean } | null = null;
  const only = '저장하면 GitHub에 올라가고, GitHub의 새 내용은 1분마다 받습니다.';
  if (repo) {
    if (phase.at === 'failed' && phase.code === 'login')
      status = { label: 'GitHub 다시 로그인', title: githubError('login'), run: login, attention: true };
    else if (waiting && phase.at !== 'busy')
      status = {
        label: `GitHub: 확인할 파일 ${waiting}개`,
        title: '양쪽에서 바뀌었거나 한쪽에서 지워진 파일이 있습니다. 눌러서 고르세요.',
        run: () => void review(),
        attention: true,
      };
    else if (phase.at === 'busy') status = { label: 'GitHub 확인 중…', title: only, run: () => {} };
    else if (phase.at === 'failed')
      status = {
        label:
          (phase.code === 'offline'
            ? 'GitHub 오프라인'
            : phase.code === 'readonly'
              ? 'GitHub 올리기 권한 없음'
              : 'GitHub 오류') + (phase.unsent ? ` · 올릴 파일 ${phase.unsent}개` : ''),
        title: `${githubError(phase.code)} 눌러서 다시 확인`,
        run: () => void check(),
        attention: phase.code === 'readonly',
      };
    else if (phase.tooBig.length)
      status = {
        label: `GitHub: 못 올린 파일 ${phase.tooBig.length}개`,
        title: `50MB보다 커서 이 PC에만 있습니다:\n${some(phase.tooBig)}`,
        run: () => void check(),
      };
    else
      status = {
        label: `GitHub ${phase.sent ? '올림 ' : ''}${phase.time}`,
        title: `마지막으로 확인한 시각. 눌러서 지금 맞추기\n${only}`,
        run: () => void check(),
      };
  }
  return { menu, status, loginOpen, closeLogin, connect, onSaved, finish };
}
