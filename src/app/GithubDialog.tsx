import { useCallback, useEffect, useRef, useState } from 'react';
import { github } from '../core/github';
import type { Repo } from '../core/github/types';
import { githubError } from './githubText';
import { openExternal } from './platform';

type Step =
  | { at: 'busy'; text: string }
  | { at: 'code'; code: string; url: string }
  | { at: 'repos'; repos: Repo[] }
  | { at: 'failed'; text: string };

const wait = (seconds: number) => new Promise((r) => setTimeout(r, seconds * 1000));

interface GithubDialogProps {
  /** Logged in, and this repository was chosen (or is the only private one). */
  onConnect: (repo: string) => void;
  onClose: () => void;
}

/** GitHub login with a code entered in the browser, then the repository (PRD C-24). */
export function GithubDialog({ onConnect, onClose }: GithubDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>({ at: 'busy', text: 'GitHub에 연결하는 중…' });
  const connect = useRef(onConnect);
  useEffect(() => {
    connect.current = onConnect;
  });
  /** Ends the login going on (the dialog closed, or a new one started). */
  const stop = useRef(() => {});

  const start = useCallback(async () => {
    stop.current();
    let going = true;
    stop.current = () => {
      going = false;
    };
    const show = (next: Step) => going && setStep(next);
    try {
      let name = await github.account();
      // A login that does not work any more starts again.
      let repos =
        name === null ? null : await github.repos().catch((err) => (err === 'login' ? null : Promise.reject(err)));
      if (!repos) {
        const login = await github.startLogin();
        show({ at: 'code', code: login.code, url: login.url });
        let every = login.interval;
        for (;;) {
          await wait(every);
          if (!going) return;
          // Offline for a moment: the code still counts.
          const state = await github.pollLogin().catch((err) => (err === 'offline' ? 'wait' : Promise.reject(err)));
          if (state === 'slower') every += 5;
          if (state === 'denied') return show({ at: 'failed', text: 'GitHub에서 로그인을 취소했습니다.' });
          if (state === 'expired')
            return show({ at: 'failed', text: '코드의 시간이 지났습니다. 새 코드를 받아 주세요.' });
          if (state === 'done') break;
        }
        show({ at: 'busy', text: '레포를 찾는 중…' });
        name = await github.account();
        repos = await github.repos();
      }
      if (!going) return;
      if (!repos.length) {
        const who = name ? `${name} 계정으로 로그인했지만 ` : '';
        return show({
          at: 'failed',
          text: `${who}연결할 레포가 없습니다. GitHub의 앱 화면에서 Install App으로 노트 레포에 설치해 주세요.`,
        });
      }
      if (repos.length === 1 && repos[0].private) connect.current(repos[0].full_name);
      else show({ at: 'repos', repos });
    } catch (err) {
      show({ at: 'failed', text: githubError(err) });
    }
  }, []);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // The app's own shortcuts must not reach the document behind.
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.code !== 'KeyC') e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    const first = setTimeout(() => void start());
    return () => {
      clearTimeout(first);
      stop.current();
      window.removeEventListener('keydown', onKey, true);
      el.close();
    };
  }, [start]);

  return (
    <dialog
      ref={dialog}
      className="github-dialog"
      aria-label="GitHub 연결"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <h2>GitHub 연결</h2>
      {step.at === 'busy' && <p>{step.text}</p>}
      {step.at === 'failed' && <p role="alert">{step.text}</p>}
      {step.at === 'code' && (
        <>
          <ol>
            <li>아래 버튼을 누르면 코드가 복사되고 GitHub가 열립니다.</li>
            <li>그 페이지에 코드를 붙여넣고 승인해 주세요.</li>
          </ol>
          <p className="github-code">{step.code}</p>
          <p className="github-hint">승인하면 자동으로 이어집니다. 코드는 15분 동안 쓸 수 있습니다.</p>
        </>
      )}
      {step.at === 'repos' && (
        <>
          <p>노트를 주고받을 레포를 고르세요.</p>
          <div className="github-repos">
            {step.repos.map((r) => (
              <button key={r.full_name} className="secondary-btn" onClick={() => onConnect(r.full_name)}>
                {r.full_name}
                {r.private ? '' : ' (공개: 누구나 볼 수 있음)'}
              </button>
            ))}
          </div>
        </>
      )}
      <footer>
        <button className="secondary-btn" onClick={onClose}>
          {step.at === 'failed' ? '닫기' : '취소'}
        </button>
        {step.at === 'code' && (
          <button
            className="primary-btn"
            onClick={() => {
              void navigator.clipboard.writeText(step.code).catch(() => {}); // it can be typed too
              void openExternal(step.url);
            }}
          >
            코드 복사하고 GitHub 열기
          </button>
        )}
        {step.at === 'failed' && (
          <button
            className="primary-btn"
            onClick={() => {
              setStep({ at: 'busy', text: 'GitHub에 연결하는 중…' });
              void start();
            }}
          >
            다시 시도
          </button>
        )}
      </footer>
    </dialog>
  );
}
