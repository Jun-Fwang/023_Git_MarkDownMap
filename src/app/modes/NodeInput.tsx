import { useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import { baseKeymap } from '@milkdown/kit/prose/commands';
import { history, redo, undo, undoDepth } from '@milkdown/kit/prose/history';
import { keymap } from '@milkdown/kit/prose/keymap';
import type { Node as PmNode } from '@milkdown/kit/prose/model';
import { AllSelection, EditorState, TextSelection, type Command } from '@milkdown/kit/prose/state';
import { EditorView } from '@milkdown/kit/prose/view';
import { nesting, runsToLabel, type LabelRun } from '../../core/markdown/labelRuns';
import type { TextColor } from '../../core/markdown/textColor';
import { ColorPick } from '../ColorPick';
import { COLOR_KEYS, colorPickPlace, isColorChordKey, isModifierKey } from '../colorKeys';
import { breakLine, colorLabel, docOf, partlyBold, runsOf, toggleFormat } from './labelSchema';

/** Where the name box goes and how it looks: as the node's own label. */
export interface NamePlace {
  /** In the canvas. */
  left: number;
  top: number;
  /** Of the map: the box is drawn in the node's own units and scaled as the node is. */
  scale: number;
  minWidth: number;
  minHeight: number;
  maxWidth: number;
  className: string;
  style: CSSProperties;
  /** `☐ ` or `☑ ` before the name of a task; not edited here. */
  task: string;
}

export interface Rename {
  id: string;
  /** Stable key of the node, to notice that the document changed under the box. */
  key: string | undefined;
  /** The name as the document has it. */
  initial: string;
  /** The same as it looks; null: a name without formats (a summary, a frame, a line). */
  runs: LabelRun[] | null;
  /** Started by typing on the selected node: the box already holds the first letter. */
  typed: boolean;
  place: NamePlace;
}

export interface NodeInputHandle {
  commit(): void;
  focus(): void;
  /** Letters typed before the name box could open. */
  held(): string;
  clear(): void;
}

/** How naming ended, when not with Enter: Tab (go on with a child) or a click elsewhere. */
export type RenameEnd = 'child' | 'blur';

interface NodeInputProps {
  rename: Rename | null;
  /** A letter was typed on the selected node. False: it cannot be renamed; 'wait': the map is being redrawn. */
  onTyping: () => boolean | 'wait';
  onDone: (value: string | null, then?: RenameEnd) => void;
  /** Ctrl+Z in a box where nothing was changed: the box closes and the map takes the key. */
  onUndo: () => void;
  handle: Ref<NodeInputHandle>;
}

/** Room for the colour buttons at the right edge of the window. */
const PICK_WIDTH = 140;

const EMPTY = docOf([]);
const freshState = (doc: PmNode) => EditorState.create({ doc, plugins: [history(), keymap(baseKeymap)] });
const initialDoc = (r: Rename) => docOf(r.runs ?? [{ text: r.initial, marks: [] }]);
const plainText = (doc: PmNode) => doc.textBetween(0, doc.content.size, '\n', (n) => n.type.spec.leafText?.(n) ?? '');

/** Makes the editor read the browser's selection now (not part of its public types). */
const followSelection = (view: EditorView) =>
  (view as unknown as { domObserver?: { flush?: () => void } }).domObserver?.flush?.();

/** The formatting keys of Preview that make sense in one line of text. */
function formatKey(e: KeyboardEvent): Command | null {
  if (e.shiftKey) return null;
  if (!e.altKey && e.code === 'KeyB') return toggleFormat('strong');
  if (!e.altKey && e.code === 'KeyI') return toggleFormat('emphasis');
  if (e.altKey && e.code === 'KeyX') return toggleFormat('delete');
  return null;
}

/**
 * The name box over a node: Enter / click away saves, Tab saves and adds a child, Esc cancels.
 * The name shows its formats while it is edited, and takes Preview's formatting keys (PRD M-22).
 * Between edits the same element stays in the page, invisible and focused, and waits for a
 * letter; replacing it when naming starts would break off the Korean letter being composed.
 */
export function NodeInput(props: NodeInputProps) {
  const { rename, handle } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const editing = useRef(false);
  /** The box the editor is set up for; one that only moved keeps what was typed. */
  const opened = useRef<string | null>(null);
  const chord = useRef(false);
  const [pick, setPick] = useState<{ x: number; y: number } | null>(null);
  const [partBold, setPartBold] = useState(false);

  const reset = (doc: PmNode) => viewRef.current?.updateState(freshState(doc));
  const closePick = () => {
    chord.current = false;
    setPick(null);
  };
  /** The name as markdown; exactly the document's own when nothing was changed. */
  const value = (): string => {
    const doc = viewRef.current!.state.doc;
    if (!rename?.runs) return plainText(doc);
    const order = nesting(rename.runs);
    const label = runsToLabel(runsOf(doc), order);
    return label === runsToLabel(rename.runs, order) ? rename.initial : label;
  };
  const finish = (result: string | null, then?: RenameEnd) => {
    if (!editing.current) return;
    editing.current = false;
    closePick();
    reset(EMPTY);
    props.onDone(result, then);
  };
  const pickColor = (color: TextColor | null) => {
    closePick();
    const view = viewRef.current;
    if (view && editing.current && rename?.runs) view.dispatch(colorLabel(view.state, color));
  };
  const typing = () => {
    if (editing.current) return;
    const started = props.onTyping();
    if (started === 'wait') return;
    if (started) editing.current = true;
    else reset(EMPTY);
  };

  const undoInBox = (view: EditorView, e: KeyboardEvent) => {
    if (!rename) return;
    if (e.code === 'KeyY' || e.shiftKey) {
      redo(view.state, view.dispatch);
      return;
    }
    const start = initialDoc(rename);
    if (undoDepth(view.state) > 0) undo(view.state, view.dispatch);
    else if (view.state.doc.eq(start)) {
      finish(null);
      props.onUndo();
      return;
    }
    // The name the first letter replaced.
    if (rename.typed && undoDepth(view.state) === 0) {
      reset(start);
      view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
    }
  };

  /** True: the key was taken, or is not for the text at all. */
  const onKey = (view: EditorView, e: KeyboardEvent): boolean => {
    // The map's own keys; what they do not take must not change the empty line.
    if (!editing.current) {
      if (e.key === 'Enter' && !e.isComposing) e.preventDefault();
      return e.key.length > 1 && e.keyCode !== 229;
    }
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
      return true;
    };
    if (chord.current && !isModifierKey(e)) {
      // The key after Ctrl+K: R / G / B colour the selection, X / 0 take its colour away.
      closePick();
      if (e.code in COLOR_KEYS || e.key === 'Escape') {
        if (e.code in COLOR_KEYS) pickColor(COLOR_KEYS[e.code]);
        return take();
      }
    }
    const ctrl = e.ctrlKey || e.metaKey;
    // The browser reports a moved caret a frame later: End and Ctrl+B right after it must not
    // format what was selected before.
    if ((ctrl || e.shiftKey) && !e.isComposing) followSelection(view);
    if (e.isComposing || e.keyCode === 229) {
      if (!ctrl && !e.altKey) e.stopPropagation();
      return false;
    }
    if (ctrl && !e.altKey && (e.code === 'KeyZ' || e.code === 'KeyY')) {
      // Taken here: the browser's own undo would go on in the document behind the box.
      undoInBox(view, e);
      return take();
    }
    if (isColorChordKey(e)) {
      if (rename?.runs) {
        const { from, to } = view.state.selection;
        const start = view.coordsAtPos(from);
        const end = view.coordsAtPos(to);
        chord.current = true;
        const at = colorPickPlace({ top: Math.min(start.top, end.top), right: end.right, bottom: end.bottom });
        setPick({ ...at, x: Math.min(at.x, window.innerWidth - PICK_WIDTH) });
      }
      return take();
    }
    const format = ctrl ? formatKey(e) : null;
    if (format) {
      if (rename?.runs) format(view.state, view.dispatch);
      return take();
    }
    if (e.key === 'Enter' && !e.altKey && ctrl !== e.shiftKey && rename?.runs) {
      // Shift+Enter or Ctrl+Enter: a line break, as in Preview.
      view.dispatch(breakLine(view.state));
      return take();
    }
    // Ctrl+S, Ctrl+Tab… are the app's.
    if ((ctrl || e.altKey) && !/^(Key[ACVX]|Arrow.*|Home|End|Backspace|Delete)$/.test(e.code)) return true;
    if (e.key === 'Enter') {
      finish(value());
      return take();
    }
    if (e.key === 'Tab') {
      if (!e.shiftKey) finish(value(), 'child');
      return take();
    }
    if (e.key === 'Escape') {
      finish(null);
      return take();
    }
    e.stopPropagation();
    return false;
  };

  const onPaste = (view: EditorView, e: ClipboardEvent): boolean => {
    const data = e.clipboardData;
    // Text copied in a name box keeps its formats; other text comes in as text.
    if (!data || (rename?.runs && data.getData('text/html').includes('data-pm-slice'))) return false;
    const text = data.getData('text/plain').replace(/\s*[\r\n]+\s*/g, ' ');
    if (text) view.dispatch(view.state.tr.insertText(text).scrollIntoView());
    return true;
  };

  const live = useRef({ onKey, onPaste, typing, finish, value });
  useLayoutEffect(() => {
    live.current = { onKey, onPaste, typing, finish, value };
  });

  useLayoutEffect(() => {
    const view = new EditorView(
      { mount: hostRef.current! },
      {
        state: freshState(EMPTY),
        attributes: { role: 'textbox', 'aria-label': '주제 이름', spellcheck: 'false', autocomplete: 'off' },
        dispatchTransaction(this: EditorView, tr) {
          if (tr.before !== this.state.doc) return; // made for a name that was closed meanwhile
          this.updateState(this.state.apply(tr));
          if (!tr.docChanged) return;
          if (editing.current) setPartBold(partlyBold(this.state.doc));
          else live.current.typing();
        },
        handlePaste: (v, e) => live.current.onPaste(v, e),
        handleDOMEvents: {
          keydown: (v, e) => live.current.onKey(v, e),
          compositionstart: () => {
            live.current.typing();
            return false;
          },
          // The browser's own bold, underline or undo.
          beforeinput: (_, e) => {
            if (!/^(format|history)/.test(e.inputType)) return false;
            e.preventDefault();
            return true;
          },
          // On a node, copied nodes and files are the map's.
          paste: () => !editing.current,
          drop: () => !editing.current,
          blur: () => {
            if (editing.current) live.current.finish(live.current.value(), 'blur');
            return false;
          },
        },
      },
    );
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useImperativeHandle(handle, () => ({
    commit: () => finish(editing.current ? value() : null),
    focus: () => viewRef.current?.dom.focus({ preventScroll: true }),
    held: () => (editing.current ? '' : (viewRef.current?.dom.textContent ?? '')),
    clear: () => reset(EMPTY),
  }));

  useLayoutEffect(() => {
    const view = viewRef.current!;
    const box = rename && `${rename.id} ${rename.key}`;
    if (box === opened.current) return;
    opened.current = box;
    // Closed from outside: the document changed and the node is not there any more.
    if (!rename && editing.current) view.updateState(freshState(EMPTY));
    editing.current = !!rename;
    if (!rename) return;
    if (!rename.typed) {
      view.updateState(freshState(initialDoc(rename)));
      const { doc } = view.state;
      view.dom.focus({ preventScroll: true });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 1, doc.content.size - 1)));
    }
    setPartBold(partlyBold(view.state.doc));
  }, [rename]);

  const place = rename?.place;
  return (
    <>
      <div
        className={place ? `mindmap-rename ${place.className}${partBold ? ' part-bold' : ''}` : 'mindmap-key-catcher'}
        style={
          place && {
            ...place.style,
            ...(place.task ? { '--task': JSON.stringify(place.task) } : {}),
            left: place.left,
            top: place.top,
            minWidth: place.minWidth,
            minHeight: place.minHeight,
            maxWidth: place.maxWidth,
            transform: `scale(${place.scale})`,
          }
        }
        data-key-catcher={place ? undefined : ''}
        data-task={place?.task ? '' : undefined}
      >
        <div ref={hostRef} tabIndex={place ? undefined : -1} />
      </div>
      {pick && <ColorPick x={pick.x} y={pick.y} onPick={pickColor} />}
    </>
  );
}
