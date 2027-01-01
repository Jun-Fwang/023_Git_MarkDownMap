import { useEffect, useRef, useState } from 'react';
import { replaceEdit } from '../core/fs/outside';
import { joinChunks, type Chunk, type Pick } from '../core/merge/merge';

interface ConflictDialogProps {
  fileName: string;
  chunks: Chunk[];
  /** The merged text, or null when the user left without choosing. */
  onDone: (text: string | null) => void;
}

const PICKS: [Pick, string][] = [
  ['mine', '내 것'],
  ['theirs', '바깥 것'],
  ['both', '둘 다'],
];

/** The heading or line above each conflict, to show where it is. */
function placesOf(chunks: Chunk[]): string[] {
  let heading = '';
  let above = '';
  const places: string[] = [];
  for (const c of chunks) {
    if (!c.same) places.push(heading || above);
    for (const l of c.same ?? []) {
      if (/^#{1,6}\s/.test(l)) heading = l;
      if (l.trim()) above = l;
    }
  }
  return places;
}

/** One side's lines, with what differs from the other side marked. */
function Side({ lines, other }: { lines: string[]; other: string[] }) {
  if (!lines.length) return <p className="conflict-none">(이 줄이 없음)</p>;
  const text = lines.join('\n');
  const { to, insert, from } = replaceEdit(other.join('\n'), text);
  const end = from + insert.length;
  const marked = other.length > 0 && to >= from;
  return (
    <pre>
      {marked ? (
        <>
          {text.slice(0, from)}
          <mark>{text.slice(from, end)}</mark>
          {text.slice(end)}
        </>
      ) : (
        text
      )}
    </pre>
  );
}

/**
 * Lines changed both here and by another program, side by side (PRD C-22): the user picks
 * for each place; everything else is merged already. Esc or 나중에 changes nothing.
 */
export function ConflictDialog({ fileName, chunks, onDone }: ConflictDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const conflicts = chunks.flatMap((c) => (c.same ? [] : [c]));
  const places = placesOf(chunks);
  const [picks, setPicks] = useState<(Pick | undefined)[]>(() => conflicts.map(() => undefined));
  const left = picks.filter((p) => !p).length;
  const pickAll = (pick: Pick) => setPicks(conflicts.map(() => pick));

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // The app's own shortcuts must not reach the document behind (Ctrl+S, Ctrl+Z, Delete …).
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.code !== 'KeyC') e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    // Stopped above for every listener below the window: Esc is the dialog's own (cancel event).
    return () => {
      window.removeEventListener('keydown', onKey, true);
      el.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="conflict-dialog"
      aria-label="겹친 수정 고르기"
      onCancel={(e) => {
        e.preventDefault();
        onDone(null);
      }}
    >
      <header>
        <h2>같은 줄을 양쪽에서 고쳤습니다</h2>
        <p>
          &apos;{fileName}&apos; 에서 {conflicts.length}곳이 겹칩니다. 나머지 수정은 자동으로 합쳐집니다.
        </p>
      </header>
      <div className="conflict-list">
        {conflicts.map((c, i) => (
          <fieldset key={i}>
            <legend>
              {i + 1}. {places[i] || '문서 처음'}
            </legend>
            <div className="conflict-sides">
              <section className={picks[i] === 'mine' || picks[i] === 'both' ? 'picked' : undefined}>
                <h3>내 수정</h3>
                <Side lines={c.mine} other={c.theirs} />
              </section>
              <section className={picks[i] === 'theirs' || picks[i] === 'both' ? 'picked' : undefined}>
                <h3>바깥 수정</h3>
                <Side lines={c.theirs} other={c.mine} />
              </section>
            </div>
            <div className="conflict-picks">
              {PICKS.map(([pick, label]) => (
                <label key={pick}>
                  <input
                    type="radio"
                    name={`conflict-${i}`}
                    checked={picks[i] === pick}
                    onChange={() => setPicks(picks.map((p, n) => (n === i ? pick : p)))}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <footer>
        {conflicts.length > 1 && (
          <>
            <button className="secondary-btn" onClick={() => pickAll('mine')}>
              모두 내 것
            </button>
            <button className="secondary-btn" onClick={() => pickAll('theirs')}>
              모두 바깥 것
            </button>
          </>
        )}
        <span>{left ? `${left}곳을 더 골라 주세요` : ''}</span>
        <button className="secondary-btn" onClick={() => onDone(null)}>
          나중에
        </button>
        <button className="primary-btn" disabled={left > 0} onClick={() => onDone(joinChunks(chunks, picks as Pick[]))}>
          이대로 합치기
        </button>
      </footer>
    </dialog>
  );
}
