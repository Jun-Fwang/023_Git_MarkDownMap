import { MODES, type Mode } from './modes/modes';

interface ModeSwitchProps {
  mode: Mode;
  onChange: (mode: Mode) => void;
  /** Two sides are shown: the buttons change the focused one. */
  split: boolean;
}

const ICONS: Record<Mode, string> = {
  preview: 'M4 2.5h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM5.5 5.5h5M5.5 8h5M5.5 10.5h3',
  mindmap: 'M1.5 6.5h4v3h-4zM10.5 2h4v3h-4zM10.5 11h4v3h-4zM5.5 8h2.5M10.5 3.5H8v9h2.5',
  editor: 'M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5',
};

/** The three modes as buttons, one below the other, at the right edge of the window (PRD C-2). */
export function ModeSwitch({ mode, onChange, split }: ModeSwitchProps) {
  return (
    <div className="mode-switch" role="group" aria-label="보기 모드">
      {MODES.map((m) => (
        <button
          key={m.id}
          className={mode === m.id ? 'active' : undefined}
          aria-pressed={mode === m.id}
          onClick={() => onChange(m.id)}
          title={split ? `${m.label} — 선택한 쪽 화면` : undefined}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={ICONS[m.id]} />
          </svg>
          {m.label}
        </button>
      ))}
    </div>
  );
}
