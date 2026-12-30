import {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type CSSProperties,
} from 'react';
import { flushSync } from 'react-dom';
import MindMap, { type MindMapNodeInstance } from 'simple-mind-map';
import Drag from 'simple-mind-map/src/plugins/Drag.js';
import Select from 'simple-mind-map/src/plugins/Select.js';
import './svgFastTranslate';
import { linkId, linksOf, parseLinkId } from '../../core/outline/links';
import { isPartlyBold, labelHtml } from '../../core/markdown/label';
import { groupId, groupsOf, parseGroupId, type GroupKind } from '../../core/outline/groups';
import { dropTargetFromDrag, navigate, stableKeys, type Direction } from '../../core/outline/navigation';
import {
  allNodes,
  buildOutline,
  findNodeAtOffset,
  hasPreview,
  sliceRange,
  type OutlineNode,
} from '../../core/outline/outline';
import { renderMarkdown } from '../../core/markdown/render';
import {
  addChild,
  addImages,
  addParent,
  addSibling,
  canHoldStyle,
  chain,
  changeStyles,
  copyNodes,
  deleteNodes,
  duplicateNode,
  groupNodes,
  minimalEdit,
  moveNodes,
  pasteNodes,
  renameGroup,
  renameNode,
  setNodeImage,
  shiftNode,
  type TextEdit,
  type TreeOpResult,
} from '../../core/treeOps/treeOps';
import { addLink, changeLink, offsetNodes, resetOffsets } from '../../core/treeOps/nodeExtras';
import { isTextInput } from '../dom';
import { ImageBaseContext, showLocalImages, type ImageBase } from '../localImages';
import { Icon } from '../Icon';
import { BlockList, type EditFlushHandle } from './BlockList';
import { drawLinks } from './mapLinks';
import { createMark, markLook, markName } from './nodeMarks';
import { drawFrames, markFrame } from './mapFrames';
import { mapToPng } from './mapImage';
import { notifyCollapsed, type MindMapViewState, type PanelSize } from './mindMapViewState';
import {
  branchStyle,
  MIND_MAP_THEMES,
  mindMapAccent,
  mindMapThemeConfig,
  NODE_COLORS,
  NODE_SHAPES,
  nodeStyleData,
  ON_COLOR_TEXT,
  readMindMapTheme,
  saveMindMapTheme,
  type MindMapThemeName,
} from './mindMapThemes';
import { IMAGE_WIDTH, MARKS, toggleMark, type NodeStyle, type Offset } from '../../core/outline/nodeStyle';
import { relativeImageSrc } from '../../core/markdown/images';
import { forgetNodeImage, imageFileName, shownImage, type ShownImage } from './nodeImages';
import { fromFile, IMAGE_DROP, imageFiles, type DroppedImage, type ImageDrop } from './imageDrop';
import { handleWheel, WheelClassifier } from './wheelGestures';

// (aliased: the hooks lint rule treats any use* call as a React hook)
const registerPlugin = MindMap.usePlugin.bind(MindMap);
registerPlugin(Drag);
registerPlugin(Select); // a box dragged on empty canvas selects the nodes in it

const LAYOUTS = [
  ['mindMap', '마인드맵'],
  ['logicalStructure', '논리 구조'],
  ['organizationStructure', '조직도'],
  ['catalogOrganization', '목록'],
] as const;
type Layout = (typeof LAYOUTS)[number][0];

const LAYOUT_KEY = 'markdownmap.mindmapLayout';
const readLayout = (): Layout => {
  try {
    const saved = localStorage.getItem(LAYOUT_KEY);
    return LAYOUTS.some(([v]) => v === saved) ? (saved as Layout) : 'mindMap';
  } catch {
    return 'mindMap';
  }
};

/** Names new summaries and frames get until they are named. */
const GROUP_NAME: Record<GroupKind, string> = { sum: '요약', frame: '묶음' };

/** The look taken with Ctrl+Alt+C, for Ctrl+Alt+V in any map (PRD M-19). */
let copiedLook: NodeStyle | null = null;

/** Label for nodes created with Tab / Enter (renamed right away). */
const NEW_TOPIC = '새 주제';

const SHORTCUTS =
  '클릭: 선택 · 빈 곳에서 끌기/Ctrl+클릭/Shift+클릭: 여러 노드 선택 · 끌기: 옮기기 · Ctrl+]: 요약으로 묶기 · Ctrl+Shift+B: 테두리로 묶기 · 우클릭 드래그: 화면 이동 · 휠: 확대/축소 · Tab: 하위 주제 · Enter/Shift+Enter: 아래/위에 주제 · Ctrl+Enter: 상위 주제 · 바로 글자 치기/F2/더블클릭: 이름 바꾸기 · Alt+↑↓: 순서 · Ctrl+C/X/V/D: 복사/잘라내기/붙여넣기/복제 · 사진: Ctrl+V 또는 끌어다 놓기 · Ctrl+/: 접기 · 노드 우클릭 또는 🎨: 색/스타일 · Delete: 삭제 · 방향키: 이동 · Ctrl+1~5: 우선순위 · F4: 메모 · Ctrl+Shift+L: 관계선 · Alt+끌기: 위치만 옮기기 · Ctrl+Z: 실행 취소';

/** What was last copied or cut in a map, and the document it came from. */
let lastClip: { text: string; from: MindMapViewState } | null = null;

/** Whether an id is a frame's or a relationship line's: the library knows nothing of those. */
const ownDrawing = (id: string) => parseGroupId(id)?.kind === 'frame' || !!parseLinkId(id);

/** The parts of the library's Drag plugin instance that MindMapView adjusts. */
interface DragInternals {
  onMouseup: (e: unknown) => Promise<void>;
  removeNodeActive: (node: unknown) => void;
  overlapNode: unknown;
  prevNode: unknown;
  nextNode: unknown;
  placeholder: { size: (width: number, height: number) => void } | null;
  checkOverlapNode: () => void;
  isDragging: boolean;
}

interface MindMapData {
  data: {
    text: string;
    uid: string;
    hasPreview: boolean;
    expand: boolean;
    /** Rendered section when the node is shown as a preview panel. */
    panelHtml?: string;
    /** Size the user dragged the panel to (default size when absent). */
    panelSize?: PanelSize;
    images?: ShownImage[];
    /** Node style from the document (PRD D-9): bold label, dark text on a fill color. */
    bold?: boolean;
    colored?: boolean;
    /** Theme / node style fields the library reads (fillColor, lineColor, shape…). */
    [style: string]: unknown;
  };
  children: MindMapData[];
}

interface DataContext {
  text: string;
  keys: Map<string, string>;
  /** Stable keys of collapsed nodes. */
  collapsed: Set<string>;
  /** Stable keys of nodes shown as preview panels. */
  panels: Set<string>;
  /** Stable keys of resized panels → their size. */
  panelSizes: Map<string, PanelSize>;
  theme: MindMapThemeName;
  layout: Layout;
  dark: boolean;
  imageBase: ImageBase;
  /** An image that was still loading can be drawn now. */
  onImage: () => void;
}

/** `branch`: index of the first-level branch the node is in (-1 for the root); `level`: 0 for the root. */
function toMindMapData(node: OutlineNode, ctx: DataContext, branch = -1, level = 0): MindMapData {
  const key = ctx.keys.get(node.id) ?? '';
  // A node shown as a panel already displays its whole section, so its children are hidden.
  const panel = ctx.panels.has(key) && hasPreview(node);
  const panelSize = panel ? ctx.panelSizes.get(key) : undefined;
  const open = !panel && !ctx.collapsed.has(key);
  // Also for a folded node: its expand button opens it without new data.
  const summaries = panel ? [] : groupsOf(node, 'sum');
  const frames = panel ? [] : groupsOf(node, 'frame');
  // First-level nodes: the first half right of the root, the rest left, as in XMind.
  const half = level === 0 ? sideSplit(node) : 0;
  const images = panel ? [] : node.images.map((i) => shownImage(i, node.style?.iw, ctx.imageBase, ctx.onImage));
  return {
    data: {
      text: node.title || (images.length ? '' : '(빈 항목)'),
      ...(node.rich && node.title ? richLabel(node.rich, node.task) : {}),
      ...(images.length ? { images } : {}),
      ...(node.style?.marks ? { marks: node.style.marks } : {}),
      ...(node.style?.note ? { note: node.style.note } : {}),
      ...(node.style?.pos?.[ctx.layout] ? { offset: node.style.pos[ctx.layout] } : {}),
      uid: node.id,
      hasPreview: hasPreview(node),
      level,
      expand: open,
      ...(frames.length ? { frames } : {}),
      ...(summaries.length
        ? {
            generalization: summaries.map((g) => ({
              text: g.name,
              uid: groupId(g),
              range: [g.first, g.last],
              summary: true,
            })),
          }
        : {}),
      ...(panel ? { panelHtml: renderMarkdown(sliceRange(ctx.text, node.sectionRange)) } : {}),
      ...(panelSize ? { panelSize } : {}),
      ...branchStyle(ctx.theme, ctx.dark, branch, level),
      ...nodeStyleData(node.style),
      ...(node.style?.bold ? { bold: true } : {}),
      ...(node.style?.bg ? { colored: true } : {}),
    },
    children: node.children.map((c, i) => {
      const child = toMindMapData(c, ctx, level === 0 ? i : branch, level + 1);
      if (level === 0) child.data.dir = i < half ? 'right' : 'left';
      return child;
    }),
  };
}

/** The label as it looks in Preview; `partBold`: bold words stand out among others. */
const richLabel = (rich: NonNullable<OutlineNode['rich']>, task: boolean | null) => ({
  html: (task === null ? '' : task ? '☑ ' : '☐ ') + labelHtml(rich),
  ...(isPartlyBold(rich) ? { partBold: true } : {}),
});

/** How many first-level nodes go right of the root: about half, without splitting a group. */
function sideSplit(root: OutlineNode): number {
  const count = root.children.length;
  const groups = [...groupsOf(root, 'sum'), ...groupsOf(root, 'frame')];
  const half = Math.ceil(count / 2);
  for (let off = 0; off < count; off++) {
    for (const at of [half + off, half - off]) {
      if (at > 0 && at <= count && !groups.some((g) => g.first < at && at <= g.last)) return at;
    }
  }
  return count;
}

/** A node's label as the user edits it: its markdown on one line. */
const labelText = (text: string, node: OutlineNode) =>
  node.labelRange ? text.slice(node.labelRange[0], node.labelRange[1]).replace(/\s*\n\s*/g, ' ') : '';

/** Parent of an index-path id ("root/0/2" → "root/0"); null for the root. */
const parentId = (id: string) => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : null);

const indexById = (node: OutlineNode, map = new Map<string, OutlineNode>()) => {
  map.set(node.id, node);
  node.children.forEach((c) => indexById(c, map));
  return map;
};

/** Whether a dialog such as the shortcut list is open over the app. */
const dialogOpen = () => !!document.querySelector('[aria-modal="true"]');

/** Whether an event is for a button, link or menu outside the map itself. */
const onControl = (target: EventTarget | null, map: HTMLElement | null) =>
  target instanceof Element &&
  !map?.contains(target) &&
  !!target.closest('button, a[href], [role^="menuitem"], summary');

/** A point of the window in the map's own coordinates, whatever its zoom and place. */
function canvasPoint(map: MindMap, e: MouseEvent): Offset {
  const at = new DOMPoint(e.clientX, e.clientY).matrixTransform(map.draw.node.getScreenCTM()!.inverse());
  return [at.x, at.y];
}

/** Siblings from one node to another, starting at the first; null when they have different parents. */
function siblingsBetween(from: string, to: string): string[] | null {
  const parent = parentId(from);
  if (parent === null || parentId(to) !== parent) return null;
  const at = (id: string) => Number(id.slice(id.lastIndexOf('/') + 1));
  const [a, b] = [at(from), at(to)];
  return Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => `${parent}/${a + (a < b ? i : -i)}`);
}

interface Shown {
  text: string;
  outline: OutlineNode;
  keys: Map<string, string>;
}

/**
 * What to select after the document changed otherwise than by an edit here: the same nodes,
 * found by their keys. After an undo, the nodes it brought back or changed.
 */
function selectionAfter(before: Shown, now: Shown, ids: string[], undone: boolean): string[] {
  const idOf = new Map([...now.keys].map(([id, key]) => [key, id]));
  if (undone) {
    const old = new Set(before.keys.values());
    const back = allNodes(now.outline).filter((n) => !old.has(now.keys.get(n.id) ?? ''));
    const top = back.filter((n) => !back.some((o) => n.id.startsWith(o.id + '/')));
    if (top.length) return top.map((n) => n.id);
  }
  const same = ids.flatMap((id) => {
    const group = parseGroupId(id);
    const at = idOf.get(before.keys.get(group ? group.parentId : id) ?? '\u0001');
    if (at === undefined || !group) return at ?? [];
    const parent = allNodes(now.outline).find((n) => n.id === at);
    return parent && groupsOf(parent, group.kind).some((g) => g.name === group.name)
      ? groupId({ ...group, parentId: at })
      : [];
  });
  if (same.length || !undone) return same;
  return [findNodeAtOffset(now.outline, minimalEdit(before.text, now.text).from).id];
}

/** Everything on the canvas by id, summary nodes too. */
function drawnNodes(map: MindMap): Map<string, MindMapNodeInstance> {
  const drawn = new Map<string, MindMapNodeInstance>();
  const walk = (node: MindMapNodeInstance) => {
    drawn.set(String(node.getData('uid')), node);
    node._generalizationList?.forEach((g) => {
      if (g.generalizationNode) drawn.set(String(g.generalizationNode.getData('uid')), g.generalizationNode);
    });
    node.children.forEach(walk);
  };
  if (map.renderer.root) walk(map.renderer.root);
  return drawn;
}

/** The element of a node or summary, or the label of a frame. */
function drawnElement(map: MindMap, id: string): Element | null {
  if (parseLinkId(id)) {
    const links = [...map.draw.node.querySelectorAll<SVGGElement>('.mm-link')];
    return links.find((g) => g.dataset.link === id)?.querySelector('.mm-link-label') ?? null;
  }
  if (parseGroupId(id)?.kind !== 'frame') return map.renderer.findNodeByUid(id)?.group?.node ?? null;
  const frames = [...map.draw.node.querySelectorAll<SVGGElement>('.mm-frame')];
  return frames.find((g) => g.dataset.group === id)?.querySelector('.mm-frame-label') ?? null;
}

// Must match .mindmap-card in styles.css.
const CARD_WIDTH = 340;
const CARD_MAX_HEIGHT = 320;

interface Card {
  id: string;
  left: number;
  top: number;
}

interface Rename {
  id: string;
  /** Stable key of the node, to notice that the document changed under the box. */
  key: string | undefined;
  initial: string;
  /** Started by typing on the selected node: the input already holds the first letter. */
  typed: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface MindMapViewProps {
  text: string;
  fileName: string;
  onEdit: (edit: TextEdit) => void;
  getInitialAnchor: () => number;
  onAnchorChange: (offset: number) => void;
  handle: Ref<EditFlushHandle>;
  /** Dark theme in effect (PRD C-6). */
  dark: boolean;
  /** Collapsed nodes and preview panels, kept by the parent so they survive mode switches. */
  viewState: MindMapViewState;
  /** Writes an image next to the document's file and returns its `src`; null when that failed. */
  onSaveImage: (name: string, bytes: Uint8Array) => Promise<string | null>;
  onNotice: (message: string) => void;
  onUndo: () => void;
  /** Asks where to save the map as a picture; resolves to its path, or null when cancelled. */
  onExportPng: (name: string, png: Uint8Array) => Promise<string | null>;
}

/**
 * MindMap mode: the document's headings and lists as an editable mind map
 * (PRD M-1 ~ M-9). Every change — drag, Tab/Enter, rename, delete, card edits —
 * is made to the markdown text through treeOps; the library's own data is never
 * trusted, the map is simply redrawn from the re-parsed document.
 * Mounted only while visible: the library cannot lay out inside a hidden element.
 */
export function MindMapView({
  text,
  fileName,
  onEdit,
  getInitialAnchor,
  onAnchorChange,
  handle,
  dark,
  viewState,
  onSaveImage,
  onNotice,
  onUndo,
  onExportPng,
}: MindMapViewProps) {
  const outline = useMemo(() => buildOutline(text, fileName), [text, fileName]);
  const nodesById = useMemo(() => indexById(outline), [outline]);
  const keys = useMemo(() => stableKeys(outline), [outline]);

  // Latest values for the library callbacks, which are registered once.
  const themeRef = useRef<MindMapThemeName>(readMindMapTheme());
  const imageBase = useContext(ImageBaseContext);
  const latest = useRef({
    text,
    outline,
    nodesById,
    keys,
    fileName,
    onEdit,
    onAnchorChange,
    getInitialAnchor,
    dark,
    imageBase,
  });
  useEffect(() => {
    latest.current = {
      text,
      outline,
      nodesById,
      keys,
      fileName,
      onEdit,
      onAnchorChange,
      getInitialAnchor,
      dark,
      imageBase,
    };
  });

  const canvasRef = useRef<HTMLDivElement>(null);
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MindMap | null>(null);
  const [layout, setLayout] = useState<Layout>(readLayout);
  const layoutRef = useRef(layout);
  const [theme, setTheme] = useState<MindMapThemeName>(readMindMapTheme);
  /** The node whose note is open. */
  const [note, setNote] = useState<{ key: string; left: number; top: number } | null>(null);
  const noteHandle = useRef<{ save: () => void } | null>(null);
  /** Stable key of the node a relationship line is being drawn from: the next node clicked is its end. */
  const [linking, setLinking] = useState<string | null>(null);
  const linkingRef = useRef<string | null>(null);
  const finishLinkRef = useRef<(toId: string) => void>(() => {});
  const openNoteRef = useRef<(id: string) => void>(() => {});
  /** Selected nodes (for the toolbar); the keyboard uses the library's live selection. */
  const [selection, setSelection] = useState<string[]>([]);
  const [palette, setPalette] = useState<{
    ids: string[];
    keys: (string | undefined)[];
    left: number;
    top: number;
  } | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [rename, setRename] = useState<Rename | null>(null);
  /**
   * Stable key of the node whose preview panel is open over the whole window (PRD M-16).
   * Node ids are index paths, so after an edit the same id may name another node.
   */
  const [fullscreen, setFullscreen] = useState<string | null>(null);
  const fullscreenNode = useMemo(() => {
    if (fullscreen === null) return null;
    for (const [id, key] of keys) if (key === fullscreen) return nodesById.get(id) ?? null;
    return null;
  }, [fullscreen, keys, nodesById]);
  const fullscreenRef = useRef<string | null>(null);
  const fullscreenHandle = useRef<EditFlushHandle | null>(null);
  useEffect(() => {
    fullscreenRef.current = fullscreenNode ? fullscreen : null;
  });
  const [wheelLog, setWheelLog] = useState<string[] | null>(null);
  const wheelLogOn = useRef(false);
  const inputRef = useRef<NodeInputHandle>(null);
  const cardHandles = useRef(new Map<string, EditFlushHandle>());
  const shared = useRef(viewState);
  const collapsed = useRef(viewState.collapsed);
  /** This view's listener for folds made elsewhere (not called for its own changes). */
  const foldListener = useRef<(() => void) | undefined>(undefined);
  const panels = useRef(viewState.panels);
  const panelSizes = useRef(viewState.panelSizes);
  /** Mind-map data for the current document, collapsed nodes and preview panels. */
  const imageReady = useRef(() => {});
  const currentData = useCallback(() => {
    const { text, outline, keys, dark, imageBase } = latest.current;
    return toMindMapData(outline, {
      text,
      keys,
      collapsed: collapsed.current,
      panels: panels.current,
      panelSizes: panelSizes.current,
      theme: themeRef.current,
      layout: layoutRef.current,
      dark,
      imageBase,
      onImage: () => imageReady.current(),
    });
  }, []);
  const selected = useRef<string[]>([]);
  /** The selected frame; the library knows nothing of frames. */
  const activeFrame = useRef<string | null>(null);
  /** Ends of the selection Shift+arrows and Shift+click extend. */
  const extent = useRef<{ from: string; to: string } | null>(null);
  /**
   * Node to select (and maybe rename) after the next redraw. `anchor`: where the node's
   * top-left corner was on screen; the view is moved so it stays there (a resized panel
   * on a left branch would otherwise jump, as the layout keeps its right edge in place).
   */
  const pending = useRef<{
    id: string;
    /** More nodes to select with it. */
    also?: string[];
    rename: boolean;
    anchor?: { left: number; top: number };
  } | null>(null);
  /**
   * Redraws asked for, and the one the library last started. While they differ from what is
   * on the canvas, the library has no selection: keys pressed then use `pending` instead,
   * and letters wait in the hidden input, so fast typing loses nothing.
   */
  const asked = useRef(0);
  const started = useRef(0);
  const redrawing = useRef(false);
  /** What the mouse button last went down on: a node or group, or null for empty canvas. */
  const pressed = useRef<string | null>(null);
  /** The Drag plugin, to call off a drag with Esc. */
  const dragRef = useRef<DragInternals | null>(null);
  const dragCancelled = useRef(false);
  /** Where on the map the button went down, and both ends of a drag with Alt (PRD M-15). */
  const pressedAt = useRef<Offset | null>(null);
  const byHand = useRef<{ from: Offset; to: Offset } | null>(null);
  /** Text after an edit made here; node ids mean nothing until the view has it. */
  const awaiting = useRef<string | null>(null);
  /**
   * New data came while the library was drawing. Given to it then, both trees stay on the
   * canvas (every node twice), so it waits until that drawing is done.
   */
  const dataWaiting = useRef(false);
  const redraw = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    asked.current++;
    redrawing.current = true;
    if (map.renderer.isRendering) dataWaiting.current = true;
    else map.setData(currentData());
  }, [currentData]);

  useImperativeHandle(handle, () => ({
    flush: () => {
      inputRef.current?.commit();
      noteHandle.current?.save();
      cardHandles.current.forEach((h) => h.flush());
      fullscreenHandle.current?.flush();
    },
  }));

  // ----- geometry ---------------------------------------------------------------------

  const nodeRect = useCallback((id: string) => {
    const el = mapRef.current && drawnElement(mapRef.current, id);
    const box = canvasRef.current?.getBoundingClientRect();
    if (!el || !box) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left - box.left, top: r.top - box.top, width: r.width, height: r.height, box };
  }, []);

  // Card position just right of its node, kept inside the canvas (PRD D-8).
  const anchorOf = useCallback(
    (id: string) => {
      const r = nodeRect(id);
      if (!r) return null;
      const left = Math.min(r.left + r.width + 8, r.box.width - CARD_WIDTH - 8);
      const top = Math.min(r.top, r.box.height - CARD_MAX_HEIGHT - 8);
      return { left: Math.max(8, left), top: Math.max(8, top) };
    },
    [nodeRect],
  );

  const toggleCard = useCallback(
    (id: string) =>
      setCards((prev) => {
        if (prev.some((c) => c.id === id)) return prev.filter((c) => c.id !== id);
        const pos = anchorOf(id);
        return pos ? [...prev, { id, ...pos }] : prev;
      }),
    [anchorOf],
  );

  /** Shows a node as an in-canvas preview of its whole section, or back as a plain node. */
  const togglePanel = useCallback(
    (id: string) => {
      const key = latest.current.keys.get(id);
      if (key === undefined) return;
      if (panels.current.has(key)) panels.current.delete(key);
      else panels.current.add(key);
      pending.current = { id, rename: false };
      redraw();
    },
    [redraw],
  );
  /** Keeps the size a panel was dragged to (null: back to the default) and lays the map out again. */
  const resizePanel = useCallback(
    (id: string, size: PanelSize | null) => {
      const key = latest.current.keys.get(id);
      if (key === undefined) return;
      if (size) panelSizes.current.set(key, size);
      else panelSizes.current.delete(key);
      const r = contentRect(mapRef.current?.renderer.findNodeByUid(id));
      pending.current = { id, rename: false, anchor: r ? { left: r.left, top: r.top } : undefined };
      redraw();
    },
    [redraw],
  );
  const togglePanelRef = useRef(togglePanel);
  const resizePanelRef = useRef(resizePanel);
  const resizeImageRef = useRef<(id: string, width: number | null) => void>(() => {});
  useEffect(() => {
    togglePanelRef.current = togglePanel;
    resizePanelRef.current = resizePanel;
  });

  // ----- selection, editing ---------------------------------------------------------------

  /** In a split view only the side being worked in takes keys. */
  const isFocusedPane = useCallback(() => {
    const pane = canvasRef.current?.closest('.pane');
    return !pane || pane.classList.contains('focused');
  }, []);
  /**
   * Puts the keyboard on the hidden input, so a letter typed on a selected node starts its
   * name box. Korean needs this: an input method only composes in the element that had the
   * focus before the first key. Never taken from a text box the user is typing in.
   */
  const catchKeys = useCallback(() => {
    const at = document.activeElement;
    if (window.getSelection()?.isCollapsed === false) return; // text marked in a preview
    if (!isFocusedPane() || fullscreenRef.current || isTextInput(at) || at?.closest('.mm-palette, [role="dialog"]'))
      return;
    inputRef.current?.focus();
  }, [isFocusedPane]);

  /** Selects nodes (or one summary or frame); `ensureVisible` moves the map to the last one. */
  const selectNodes = useCallback(
    (ids: string[], ensureVisible: boolean) => {
      const map = mapRef.current;
      if (!map) return;
      const frame = ids.length === 1 && ownDrawing(ids[0]) ? ids[0] : null;
      const drawn = ids.length > 1 ? drawnNodes(map) : null;
      const nodes = ids.flatMap((id) => (drawn ? drawn.get(id) : map.renderer.findNodeByUid(id)) ?? []);
      if (!nodes.length && !frame) return;
      activeFrame.current = frame;
      markFrame(map, frame);
      map.renderer.clearActiveNodeList();
      nodes.forEach((n) => map.renderer.addNodeToActiveList(n));
      if (frame) {
        map.renderer.emitNodeActiveEvent(null);
        selected.current = [frame];
        setSelection([frame]);
      } else map.renderer.emitNodeActiveEvent(nodes[nodes.length - 1]);
      catchKeys();
      const node = nodes[nodes.length - 1];
      if (ensureVisible && node) {
        const r = node.group.node.getBoundingClientRect();
        const box = canvasRef.current!.getBoundingClientRect();
        if (r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom) {
          map.renderer.moveNodeToCenter(node, false);
        }
      }
    },
    [catchKeys],
  );
  const selectNode = useCallback(
    (id: string, ensureVisible: boolean) => selectNodes([id], ensureVisible),
    [selectNodes],
  );

  const startRename = useCallback(
    (id: string, typed = false): boolean => {
      const { text, nodesById } = latest.current;
      const node = nodesById.get(id);
      const group = parseGroupId(id);
      const link = parseLinkId(id) && linksOf(latest.current.outline).find((l) => linkId(l) === id);
      // The virtual root is the file name, not text in the document.
      if (!group && !link && (!node || (node.kind === 'root' && node.depth === 0))) return false;
      const r = nodeRect(id);
      if (!r) return false;
      const initial = link ? link.text : group ? group.name : labelText(text, node!);
      const box = { left: r.left, top: r.top, width: Math.max(r.width + 24, 180), height: r.height };
      pressed.current = id; // until the mouse is used, leaving the box leaves this node selected
      // At once: until the box is open, the next key would go to the map.
      flushSync(() => setRename({ id, key: latest.current.keys.get(id), initial, typed, ...box }));
      return true;
    },
    [nodeRect],
  );

  /**
   * Applies a treeOps result to the document and remembers what to select afterwards:
   * `keep` (ids in the new document), else the node the result points at.
   */
  const apply = useCallback((result: TreeOpResult | null, thenRename = false, keep?: string[]) => {
    const { text, fileName, onEdit } = latest.current;
    if (!result || result.text === text) return;
    if (keep?.length) pending.current = { id: keep[0], also: keep.slice(1), rename: thenRename };
    else {
      const next = buildOutline(result.text, fileName);
      pending.current = { id: findNodeAtOffset(next, result.focus).id, rename: thenRename };
    }
    awaiting.current = result.text;
    asked.current++;
    redrawing.current = true;
    onEdit(result.edit);
  }, []);

  useEffect(() => {
    resizeImageRef.current = (id, width) => {
      const { text, outline } = latest.current;
      apply(changeStyles(text, outline, [id], (own) => ({ ...own, iw: width ?? undefined })));
    };
  });

  /** Opens a folded node or a preview panel, so that a node added under it shows. */
  const reveal = useCallback((id: string) => {
    const key = latest.current.keys.get(id) ?? '';
    if (collapsed.current.delete(key)) notifyCollapsed(shared.current, foldListener.current);
    panels.current.delete(key);
  }, []);

  /** A name box was left by a click: what was clicked is selected, also after the redraw for the name. */
  const leaveFor = (id: string | null) => {
    if (!redrawing.current) return;
    pending.current = id === null ? null : { id, rename: false };
    selected.current = id === null ? [] : [id];
  };

  /** Saves a name; Tab goes on with a child, as one undo step. */
  const commitName = useCallback(
    (id: string, value: string, then?: RenameEnd) => {
      const { text, outline, nodesById } = latest.current;
      const group = parseGroupId(id);
      const link = parseLinkId(id);
      if (link) {
        apply(changeLink(text, outline, link, value), false, [id]);
        if (then === 'blur') leaveFor(pressed.current);
        return;
      }
      if (group) {
        const name = value.replace(/\s+/g, ' ').trim().slice(0, 180);
        const result = name ? renameGroup(text, outline, group, name) : null;
        if (result?.name) apply(result, false, [groupId({ ...group, name: result.name })]);
        if (then === 'blur') leaveFor(pressed.current);
        return;
      }
      const node = nodesById.get(id);
      if (!node) return;
      const renamed = value === labelText(text, node) ? null : renameNode(text, outline, id, value);
      if (then === 'child') {
        reveal(id);
        apply(
          chain(text, outline, renamed, (t, o) => addChild(t, o, id, NEW_TOPIC)),
          true,
        );
        return;
      }
      apply(renamed);
      if (then === 'blur') leaveFor(pressed.current);
    },
    [apply, reveal],
  );

  const finishRename = useCallback(
    (value: string | null, then?: RenameEnd) => {
      setRename(null);
      if (rename && value !== null) commitName(rename.id, value, then);
    },
    [rename, commitName],
  );

  /** Opens the palette for nodes, a summary or a frame at a canvas position, kept inside the canvas. */
  const openPalette = useCallback((ids: string[], left: number, top: number) => {
    const { nodesById } = latest.current;
    const able = ids.filter(
      (id) => parseGroupId(id) || parseLinkId(id) || (nodesById.has(id) && canHoldStyle(nodesById.get(id)!)),
    );
    const box = canvasRef.current?.getBoundingClientRect();
    if (!able.length || !box) return;
    setPalette({
      ids: able,
      keys: able.map((id) => latest.current.keys.get(id)),
      left: Math.max(8, Math.min(left, box.width - PALETTE_SIZE.width - 8)),
      top: Math.max(8, Math.min(top, box.height - PALETTE_SIZE.height - 8)),
    });
  }, []);

  // ----- the library instance ------------------------------------------------------------

  const initialLayout = useRef(layout);
  useEffect(() => {
    let map: MindMap | null = null;
    const state = shared.current;
    const wheelClassifier = new WheelClassifier();
    let initialized = false;

    // The Drag plugin looks for the node under the dragged one at most every 300 ms
    // and never re-checks on release, so a quick drop landed nowhere. Check more often
    // while dragging, and once more right before the plugin handles the release
    // (capture phase runs before its window "mouseup" listener).
    let onReleaseCapture: ((e: MouseEvent) => void) | null = null;
    let stopMoveCapture = () => {};
    const fixDropDetection = (m: MindMap) => {
      const drag = (m as unknown as { drag?: DragInternals }).drag;
      if (!drag) return;
      dragRef.current = drag;
      const checkNow = (Drag as unknown as { prototype: DragInternals }).prototype.checkOverlapNode.bind(drag);
      let last = 0;
      drag.checkOverlapNode = () => {
        const now = performance.now();
        if (now - last < 50) return;
        last = now;
        if (altDown) noTarget();
        else checkNow();
      };
      // With Alt only the place of the node changes: nothing is a target.
      let altDown = false;
      const noTarget = () => {
        if (drag.overlapNode) drag.removeNodeActive(drag.overlapNode);
        drag.overlapNode = drag.prevNode = drag.nextNode = null;
        drag.placeholder?.size(0, 0);
      };
      const onMoveCapture = (e: MouseEvent) => {
        altDown = e.altKey;
      };
      window.addEventListener('mousemove', onMoveCapture, true);
      onReleaseCapture = (e) => {
        byHand.current = null;
        if (!drag.isDragging) return;
        // Alt may be let go of a moment before the button.
        if ((e.altKey || altDown) && pressedAt.current) {
          noTarget();
          byHand.current = { from: pressedAt.current, to: canvasPoint(m, e) };
        } else checkNow();
      };
      stopMoveCapture = () => window.removeEventListener('mousemove', onMoveCapture, true);
      window.addEventListener('mouseup', onReleaseCapture, true);
    };
    const unfixDropDetection = () => {
      stopMoveCapture();
      if (onReleaseCapture) window.removeEventListener('mouseup', onReleaseCapture, true);
    };
    // Also when the explorer opens or the window is split: the library keeps the size and
    // place of its element, and counts mouse positions from them.
    const sizes = new ResizeObserver(([entry]) => {
      if (map && entry.contentRect.width > 0 && entry.contentRect.height > 0) map.resize();
    });
    const followView = () =>
      setCards((prev) =>
        prev.flatMap((c) => {
          const pos = anchorOf(c.id);
          return pos ? [{ id: c.id, ...pos }] : [];
        }),
      );
    const followBox = () =>
      setRename((prev) => {
        const r = prev && nodeRect(prev.id);
        if (!r || (Math.abs(r.left - prev.left) < 1 && Math.abs(r.top - prev.top) < 1)) return prev;
        return { ...prev, left: r.left, top: r.top };
      });
    // Headings folded or unfolded in a preview of the same document (PRD P-13).
    const onFoldElsewhere = () => redraw();
    // Several images are usually ready together: one redraw for all of them.
    let imageTimer: ReturnType<typeof setTimeout> | undefined;
    imageReady.current = () => {
      clearTimeout(imageTimer);
      imageTimer = setTimeout(onFoldElsewhere, 30);
    };
    const frameActions = {
      onSelect: (id: string) => selectNode(id, false),
      onRename: (id: string) => startRename(id),
      onMenu: (id: string, e: MouseEvent) => {
        const box = canvasRef.current?.getBoundingClientRect();
        if (box) openPalette([id], e.clientX - box.left, e.clientY - box.top);
      },
    };
    const onRenderStart = () => {
      started.current = asked.current;
    };
    const onRenderEnd = () => {
      if (dataWaiting.current) {
        dataWaiting.current = false;
        map?.setData(currentData());
        return;
      }
      if (started.current !== asked.current) return; // newer data is waiting to be drawn
      redrawing.current = false;
      awaiting.current = null;
      if (map) {
        drawFrames(map, activeFrame.current, frameActions);
        drawLinks(map, linksOf(latest.current.outline), activeFrame.current, frameActions);
      }
      followView();
      followBox();
      if (!initialized) {
        initialized = true;
        // Open at the part of the document the user was looking at (PRD C-3).
        const anchor = latest.current.getInitialAnchor();
        // The node there may be hidden (inside a collapsed node or a preview panel):
        // use its nearest ancestor that is on the canvas.
        let id: string | null = findNodeAtOffset(latest.current.outline, anchor).id;
        while (id && !map?.renderer.findNodeByUid(id)) id = parentId(id);
        const shown = id ? map?.renderer.findNodeByUid(id) : null;
        if (anchor > 0 && id && id !== 'root' && shown) {
          selectNode(id, false);
          map?.renderer.moveNodeToCenter(shown, false);
        }
        return;
      }
      const next = pending.current;
      pending.current = null;
      if (next && !next.also?.length && map && !drawnElement(map, next.id) && !parseGroupId(next.id)) {
        // Under a folded node: the nearest one that shows.
        let id: string | null = next.id;
        while (id && !drawnElement(map, id)) id = parentId(id);
        if (id) Object.assign(next, { id, rename: false });
      }
      if (next) {
        const moved = next.anchor && map?.renderer.findNodeByUid(next.id);
        if (moved && next.anchor) {
          const r = contentRect(moved)!;
          map?.view.translateXY(next.anchor.left - r.left, next.anchor.top - r.top);
        }
        // A resized panel stays put even if it now reaches past the window edge.
        selectNodes([next.id, ...(next.also ?? [])], !next.anchor && !next.also?.length);
      } else if (selected.current.length) {
        selectNodes(selected.current, false);
      }
      // Letters typed meanwhile are the start of the name.
      const id = next?.id ?? (selected.current.length === 1 ? selected.current[0] : null);
      const typed = !!inputRef.current?.held();
      if (id && (typed || next?.rename) && !startRename(id, typed)) inputRef.current?.clear();
    };

    // Created on the next tick: destroying an instance during its first async
    // render throws inside the library (Phase 0 finding), e.g. under StrictMode.
    const timer = setTimeout(() => {
      map = new MindMap({
        el: mapElRef.current!,
        data: currentData(),
        layout: initialLayout.current,
        themeConfig: mindMapThemeConfig(themeRef.current, latest.current.dark),
        isUseCustomNodeContent: true,
        customCreateNodeContent: (node: MindMapNodeInstance) =>
          createNodeContent(node, {
            onPreview: toggleCard,
            onTogglePanel: (id) => togglePanelRef.current(id),
            onResizePanel: (id, size) => resizePanelRef.current(id, size),
            onResizeImage: (id, width) => resizeImageRef.current(id, width),
            onNote: (id) => openNoteRef.current(id),
            onFullscreen: (id) => setFullscreen(latest.current.keys.get(id) ?? null),
            imageBase: () => latest.current.imageBase,
          }),
        // The library's own width handles (invisible 4 px strips on a node's sides) only
        // widen the node box, never its custom HTML: a panel's content stayed narrow
        // (UPDATE_NEEDS round 2). Panels have their own edge/corner handles instead.
        enableDragModifyNodeWidth: false,
        // Right-button drag moves the canvas. Wheel input (wheelGestures.ts): the mouse
        // wheel zooms around the pointer; on a touchpad two fingers pan and a pinch zooms.
        useLeftKeySelectionRightKeyDrag: true,
        customHandleMousewheel: (e: WheelEvent) => {
          if (!map) return;
          const m = map;
          const kind = handleWheel(
            {
              view: m.view,
              toPos: (x, y) => m.toPos(x, y),
              minScale: Number(m.opt.minZoomRatio ?? 20) / 100,
              maxScale: Number(m.opt.maxZoomRatio ?? 400) / 100,
              pageHeight: m.height,
            },
            wheelClassifier,
            e,
          );
          if (wheelLogOn.current) {
            const label = { pan: '이동', pinch: '핀치', notch: '휠' }[kind];
            const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
            const line = `${label}  ${e.deltaX.toFixed(1)}  ${e.deltaY.toFixed(1)}  ${legacy ?? '-'}  ${e.ctrlKey ? 'ctrl' : '-'}  ${e.deltaMode}`;
            setWheelLog((prev) => [line, ...(prev ?? [])].slice(0, 12));
          }
        },
        // The library must not change its own data: its shortcuts, text editor and
        // quick-add button are off, and drops are turned into treeOps moves.
        customCheckEnableShortcut: () => false,
        beforeTextEdit: () => false,
        isShowCreateChildBtnIcon: false,
        // Selection / hover outline in the app accent color.
        hoverRectColor: mindMapAccent(latest.current.dark),
        hoverRectPadding: 3,
        beforeDragEnd: ({ overlapNodeUid, prevNodeUid, nextNodeUid, beingDragNodeList }) => {
          if (dragCancelled.current) return true;
          const ids = beingDragNodeList.map((n) => String(n.getData('uid')));
          if (byHand.current) {
            const { from, to } = byHand.current;
            const by: Offset = [Math.round(to[0] - from[0]), Math.round(to[1] - from[1])];
            const { text, outline } = latest.current;
            const result = offsetNodes(text, outline, ids, layoutRef.current, by);
            setTimeout(() => apply(result, false, ids), 0);
            return true;
          }
          const target = dropTargetFromDrag({ overlapNodeUid, prevNodeUid, nextNodeUid });
          if (target && !parseGroupId(target.targetId)) {
            const { text, outline } = latest.current;
            const result = moveNodes(text, outline, ids, target);
            // After the library has finished its own drag cleanup.
            setTimeout(() => apply(result), 0);
          }
          return true; // always cancel the library's own move
        },
      });
      map.on('node_active', (_, list) => {
        const ids = (list as MindMapNodeInstance[]).map((n) => String(n.getData('uid')));
        if (!ids.length && (redrawing.current || activeFrame.current)) return; // not cleared by the user
        if (ids.length && activeFrame.current) {
          activeFrame.current = null;
          markFrame(map!, null);
        }
        selected.current = ids;
        setSelection(ids);
        const n = latest.current.nodesById.get(ids[ids.length - 1]);
        if (n) latest.current.onAnchorChange(n.sectionRange[0]);
        if (n) catchKeys();
      });
      map.on('node_dblclick', (node) => startRename(String((node as MindMapNodeInstance).getData('uid'))));
      map.on('node_click', (node, e) => {
        // Shift+click: every sibling from the selected node to this one.
        const { shiftKey, ctrlKey } = e as MouseEvent;
        const to = String((node as MindMapNodeInstance).getData('uid'));
        if (linkingRef.current) return finishLinkRef.current(to);
        // The live selection: `selected` learns of a change on the library's timer.
        const now = map!.renderer.activeNodeList.map((n) => String(n.getData('uid')));
        if (!shiftKey || !now.length) {
          extent.current = null;
          // A plain click on one of several selected nodes leaves only that one (the library
          // does nothing for a node that is selected already).
          if (!ctrlKey && now.length > 1 && now.includes(to)) selectNodes([to], false);
          return;
        }
        // At once, not on a timer: a key may follow before it. The library then finds the
        // clicked node selected and leaves the selection alone.
        const from = extent.current?.from ?? now[0];
        extent.current = { from, to };
        selectNodes(siblingsBetween(from, to) ?? [...now.filter((id) => id !== to), to], false);
      });
      map.on('draw_click', () => {
        if (linkingRef.current) finishLinkRef.current('');
        if (!activeFrame.current) return;
        activeFrame.current = null;
        markFrame(map!, null);
        selected.current = [];
        setSelection([]);
      });
      // Right-click on a node: its style palette at the pointer (the library selects the node first).
      map.on('node_contextmenu', (e, node) => {
        const ev = e as MouseEvent;
        const box = canvasRef.current?.getBoundingClientRect();
        if (!box) return;
        const id = String((node as MindMapNodeInstance).getData('uid'));
        // On one of several selected nodes: for all of them (the library has just dropped the others).
        const ids = beforeRightClick.current.includes(id) ? beforeRightClick.current : [id];
        if (ids.length > 1) selectNodes(ids, false);
        openPalette(ids, ev.clientX - box.left, ev.clientY - box.top);
      });
      map.on('expand_btn_click', (node) => {
        // Read the new state after the library has toggled it.
        setTimeout(() => {
          const n = node as MindMapNodeInstance;
          const key = latest.current.keys.get(String(n.getData('uid')));
          if (key === undefined) return;
          if (n.getData('expand')) collapsed.current.delete(key);
          else collapsed.current.add(key);
          notifyCollapsed(shared.current, onFoldElsewhere);
          // Expanding a preview panel shows its children again as nodes.
          if (n.getData('expand') && panels.current.delete(key)) redraw();
        }, 0);
      });
      foldListener.current = onFoldElsewhere;
      shared.current.listeners.add(onFoldElsewhere);
      map.on('view_data_change', followView);
      map.on('view_data_change', followBox);
      map.on('node_tree_render_start', onRenderStart);
      map.on('node_tree_render_end', onRenderEnd);
      mapRef.current = map;
      sizes.observe(mapElRef.current!);
      fixDropDetection(map);
    }, 0);
    return () => {
      clearTimeout(timer);
      clearTimeout(imageTimer);
      imageReady.current = () => {};
      state.listeners.delete(onFoldElsewhere);
      unfixDropDetection();
      sizes.disconnect();
      map?.destroy();
      mapRef.current = null;
      dataWaiting.current = false;
    };
  }, [
    anchorOf,
    toggleCard,
    selectNode,
    selectNodes,
    startRename,
    apply,
    currentData,
    redraw,
    openPalette,
    catchKeys,
    nodeRect,
  ]);

  // The document changed (an edit here, in a card, or undo): redraw from the new outline.
  const firstOutline = useRef(true);
  const shown = useRef({ text, outline, keys });
  useEffect(() => {
    const before = shown.current;
    shown.current = { text, outline, keys };
    if (firstOutline.current) {
      firstOutline.current = false;
      return;
    }
    if (text !== before.text && text !== awaiting.current) {
      // Undo, a card, the other side of a split view: ids may mean other nodes now.
      const here = document.activeElement;
      const undone = isFocusedPane() && (here === document.body || !!here?.closest('[data-key-catcher]'));
      const ids = selectionAfter(before, { text, outline, keys }, selected.current, undone);
      selected.current = ids;
      pending.current = undone && ids.length ? { id: ids[0], also: ids.slice(1), rename: false } : null;
    }
    redraw();
  }, [text, outline, keys, redraw, isFocusedPane, imageBase.docPath, imageBase.rootPath]);

  // App theme or mind-map theme switched while the map is open.
  const firstDark = useRef(true);
  useEffect(() => {
    if (firstDark.current) {
      firstDark.current = false;
      return;
    }
    themeRef.current = theme;
    mapRef.current?.updateConfig({ hoverRectColor: mindMapAccent(dark) });
    mapRef.current?.setThemeConfig(mindMapThemeConfig(theme, dark));
    // Branch colors are node data: redraw with them.
    redraw();
  }, [dark, theme, redraw]);

  // ----- node style palette (PRD M-10) -------------------------------------------------------

  /** Styles live on the node's own line, so the virtual root (file name) and empty items cannot have one. */
  const canStyle = (id: string) => {
    const n = nodesById.get(id);
    return !!n && canHoldStyle(n);
  };
  const applyStyle = useCallback(
    (ids: string[], patch: NodeStyle, withDescendants: boolean) => {
      const { text, outline, nodesById } = latest.current;
      const all = withDescendants
        ? ids.flatMap((id) => (nodesById.has(id) ? allNodes(nodesById.get(id)!).map((n) => n.id) : []))
        : ids;
      apply(
        changeStyles(text, outline, all, (own) => ({ ...own, ...patch })),
        false,
        ids,
      );
    },
    [apply],
  );

  // ----- summaries and frames (PRD M-18) ----------------------------------------------------

  /** Gathers the selected nodes into a summary or a frame and asks for its name, or selects the one they are. */
  const gather = useCallback(
    (ids: string[], kind: GroupKind) => {
      const { text, outline, nodesById } = latest.current;
      // Exactly the nodes of a group: select it, the way to it with the keyboard.
      const own = ids.length ? nodesById.get(parentId(ids[0]) ?? '') : undefined;
      const group =
        own &&
        groupsOf(own, kind).find((g) => {
          const members = own.children.filter((c) => c.style?.[kind] === g.name);
          return members.length === ids.length && members.every((m) => ids.includes(m.id));
        });
      if (group) return selectNode(groupId(group), true);
      const result = groupNodes(text, outline, ids, kind, GROUP_NAME[kind]);
      if (result) apply(result, true, [groupId({ kind, ...result })]);
    },
    [apply, selectNode],
  );
  /** Takes a summary or frame off its nodes, which stay. */
  const dissolve = useCallback(
    (id: string) => {
      const { text, outline } = latest.current;
      const group = parseGroupId(id);
      const parent = group && latest.current.nodesById.get(group.parentId);
      const members = parent?.children.filter((c) => c.style?.[group!.kind] === group!.name).map((c) => c.id);
      activeFrame.current = null;
      if (group) apply(renameGroup(text, outline, group, null), false, members);
    },
    [apply],
  );

  // ----- markers, notes, relationship lines, places by hand (PRD M-15, M-20) ----------------

  /** Puts a marker on nodes, or takes it off when all of them have it. */
  const markNodes = useCallback(
    (ids: string[], mark: string) => {
      const { text, outline, nodesById } = latest.current;
      const all = ids.every((id) => nodesById.get(id)?.style?.marks?.includes(mark));
      const result = changeStyles(text, outline, ids, (own) =>
        !all && own.marks?.includes(mark) ? own : { ...own, marks: toggleMark(own.marks, mark) },
      );
      apply(result, false, ids);
    },
    [apply],
  );

  /** Starts a line at the selected node; between two selected nodes it is drawn at once. */
  const startLink = useCallback(
    (ids: string[]) => {
      const { nodesById, keys } = latest.current;
      const from = ids.filter((id) => nodesById.has(id));
      if (!from.length) return;
      if (!canHoldStyle(nodesById.get(from[0])!)) return onNotice('이름이 없는 노드에는 관계선을 그을 수 없습니다');
      linkingRef.current = keys.get(from[0])!;
      setLinking(linkingRef.current);
      if (from.length === 2) finishLinkRef.current(from[1]);
      // From a button, which goes on to have the focus: the arrow keys and Enter are the map's.
      else {
        catchKeys();
        setTimeout(catchKeys); // and once the palette it was chosen in is gone
      }
    },
    [onNotice, catchKeys],
  );
  /** Ends the line at a node; '' calls it off. */
  const finishLink = (toId: string) => {
    const from = [...keys].find(([, key]) => key === linkingRef.current)?.[0];
    linkingRef.current = null;
    setLinking(null);
    const to = nodesById.get(toId);
    if (!from || !toId || from === toId) return;
    if (!to || !canHoldStyle(to)) return onNotice('이름이 없는 노드나 묶음에는 관계선을 이을 수 없습니다');
    const result = addLink(text, outline, from, toId);
    if (result) apply(result, false, [linkId({ fromId: from, key: result.key })]);
    else onNotice('이미 이어진 노드입니다');
  };

  const openNote = (id: string) => {
    const node = nodesById.get(id);
    const key = keys.get(id);
    if (!node || key === undefined) return;
    if (!canHoldStyle(node)) return onNotice('이름이 없는 노드에는 메모를 쓸 수 없습니다');
    const r = redrawing.current ? null : nodeRect(id);
    if (!r) {
      // Right after an edit the map is still being drawn: the note opens when it is there.
      if (redrawing.current) setTimeout(() => openNoteRef.current(id), 30);
      return;
    }
    setPalette(null);
    pressed.current = id; // until the mouse is used, closing the note leaves this node selected
    setNote({
      key,
      left: Math.max(8, Math.min(r.left, r.box.width - NOTE_SIZE.width - 8)),
      top: Math.max(8, Math.min(r.top + r.height + 6, r.box.height - NOTE_SIZE.height - 8)),
    });
  };
  const noteNode = note ? [...nodesById.values()].find((n) => keys.get(n.id) === note.key) : undefined;
  if (note && !noteNode) setNote(null);
  const saveNote = (value: string) => {
    if (noteNode)
      apply(
        changeStyles(text, outline, [noteNode.id], (own) => ({ ...own, note: value })),
        false,
        [noteNode.id],
      );
  };
  useEffect(() => {
    finishLinkRef.current = finishLink;
    openNoteRef.current = openNote;
  });

  /** Nodes moved by hand in this layout. */
  const movedByHand = useMemo(
    () => allNodes(outline).flatMap((n) => (n.style?.pos?.[layout] ? [n.id] : [])),
    [outline, layout],
  );

  // ----- images (PRD M-17) -----------------------------------------------------------------

  /** Saves images next to the document and puts them on a node. */
  const insertImages = useCallback(
    async (id: string, images: DroppedImage[]) => {
      const map = mapRef.current;
      const key = latest.current.keys.get(id);
      const srcs: string[] = [];
      for (const image of images) {
        const { docPath } = latest.current.imageBase;
        // Already in the document's folder: linked where it is, not copied.
        const inPlace = image.path && docPath ? relativeImageSrc(image.path, docPath) : null;
        const name = imageFileName(image.name, image.type);
        if (!inPlace && !name) continue;
        const src = inPlace ?? (await onSaveImage(name!, await image.bytes()));
        if (!src) return;
        forgetNodeImage(src, latest.current.imageBase);
        srcs.push(src);
      }
      if (!srcs.length) return onNotice('넣을 수 없는 사진 형식입니다');
      if (mapRef.current !== map) {
        // The view was closed meanwhile and does not know the document's text any more.
        return onNotice('사진은 images 폴더에 저장했지만, 마인드맵이 닫혀 노드에 넣지 못했습니다');
      }
      // The document may have changed while the files were written: find the node again.
      const { text, outline, keys } = latest.current;
      const at = [...keys].find(([, k]) => k === key)?.[0];
      if (at === undefined) return onNotice('사진을 넣을 노드가 없어졌습니다');
      if (srcs.length > 1) reveal(at);
      apply(addImages(text, outline, at, srcs));
    },
    [apply, reveal, onSaveImage, onNotice],
  );
  const insertImagesSafely = useCallback(
    (id: string, images: DroppedImage[]) =>
      void insertImages(id, images).catch((err) => onNotice(`사진을 넣지 못했습니다: ${String(err)}`)),
    [insertImages, onNotice],
  );

  /** Id of the node drawn at a point of the window. */
  const nodeAt = useCallback((x: number, y: number) => {
    const el = document.elementFromPoint(x, y)?.closest('g.smm-node');
    if (!el) return null;
    for (const id of latest.current.nodesById.keys()) {
      if (mapRef.current?.renderer.findNodeByUid(id)?.group?.node === el) return id;
    }
    return null;
  }, []);

  // ----- keyboard (XMind-style, PRD M-5) ----------------------------------------------------

  /**
   * The selected nodes, or the one selected summary or frame. The library announces a click selection (node_active) on a timer,
   * so a key pressed right after the click would still see the old one: read the live list.
   */
  const selectedNodes = useCallback((): string[] => {
    if (redrawing.current) {
      if (awaiting.current !== null && awaiting.current !== latest.current.text) return [];
      const next = pending.current;
      return next ? [next.id, ...(next.also ?? [])] : selected.current;
    }
    const active = mapRef.current?.renderer.activeNodeList;
    if (!active) return selected.current;
    if (!active.length && activeFrame.current) return [activeFrame.current];
    return active.map((n) => String(n.getData('uid')));
  }, []);
  /** The one selected node, summary or frame; null when there are several. */
  const selectedNode = useCallback(() => {
    const ids = selectedNodes();
    return ids.length === 1 ? ids[0] : null;
  }, [selectedNodes]);
  /** The selection when the right button went down: the library then drops all but one node. */
  const beforeRightClick = useRef<string[]>([]);

  const toggleFold = useCallback(
    (id: string) => {
      const { nodesById, keys } = latest.current;
      const key = keys.get(id);
      if (key === undefined || !nodesById.get(id)?.children.length) return;
      if (panels.current.has(key) || collapsed.current.has(key)) reveal(id);
      else {
        collapsed.current.add(key);
        notifyCollapsed(shared.current, foldListener.current);
      }
      pending.current = { id, rename: false };
      redraw();
    },
    [reveal, redraw],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || isTextInput(e.target)) return;
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt') return;
      // A panel open over the window owns the keyboard (Esc closes it there).
      if (fullscreenRef.current || !isFocusedPane() || dialogOpen() || noteHandle.current) return;
      // A focused button or menu keeps the keys that work it.
      if (/^(Enter|Tab| |Arrow.*)$/.test(e.key) && onControl(e.target, mapElRef.current)) return;
      if (e.key === 'Escape' && dragRef.current?.isDragging) {
        e.preventDefault();
        dragCancelled.current = true;
        void dragRef.current.onMouseup(e);
        return;
      }
      const { text, outline, nodesById, keys } = latest.current;
      const ctrl = e.ctrlKey && !e.altKey;
      if (linkingRef.current && (e.key === 'Escape' || e.key === 'Enter')) {
        e.preventDefault();
        finishLinkRef.current(e.key === 'Enter' ? (selectedNodes()[0] ?? '') : '');
        return;
      }
      if (ctrl && !e.shiftKey && e.code === 'KeyA') {
        e.preventDefault();
        const drawn = mapRef.current ? drawnNodes(mapRef.current) : new Map<string, unknown>();
        selectNodes(
          allNodes(outline).flatMap((n) => (n.kind !== 'root' && drawn.has(n.id) ? [n.id] : [])),
          false,
        );
        return;
      }
      const ids = selectedNodes();
      if (!ids.length) return;
      if (e.ctrlKey && e.altKey && !e.shiftKey && e.code === 'KeyV') {
        e.preventDefault();
        if (copiedLook) applyStyle(ids, copiedLook, false);
        return;
      }
      const priority = /^(?:Digit|Numpad)([1-5])$/.exec(e.code)?.[1];
      if (ctrl && !e.shiftKey && priority) {
        e.preventDefault();
        markNodes(ids, `p${priority}`);
        return;
      }
      if (ctrl && e.shiftKey && e.code === 'KeyL') {
        e.preventDefault();
        startLink(ids);
        return;
      }
      if (e.key === 'F4' && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        openNoteRef.current(ids[ids.length - 1]);
        return;
      }
      const kind =
        ctrl && !e.shiftKey && e.code === 'BracketRight'
          ? 'sum'
          : ctrl && e.shiftKey && e.code === 'KeyB'
            ? 'frame'
            : null;
      if (kind) {
        e.preventDefault();
        gather(ids, kind);
        return;
      }
      if (e.shiftKey && !e.ctrlKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        // From where the selection was started to one further.
        e.preventDefault();
        const at = extent.current;
        const ends =
          at && ids.includes(at.from) && ids.includes(at.to) ? at : { from: ids[0], to: ids[ids.length - 1] };
        const to = navigate(outline, ends.to, e.key === 'ArrowUp' ? 'up' : 'down');
        extent.current = { from: ends.from, to };
        selectNodes(siblingsBetween(ends.from, to) ?? [...ids, to], false);
        return;
      }
      extent.current = null;
      if (ids.length > 1) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          apply(deleteNodes(text, outline, ids));
        } else if (e.key === 'Escape') mapRef.current?.execCommand('CLEAR_ACTIVE_NODE');
        else if (/^Arrow/.test(e.key) && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          selectNode(ids[ids.length - 1], true);
        }
        return;
      }
      const id = ids[0];
      const group = parseGroupId(id);
      const link = parseLinkId(id);
      const node = nodesById.get(id);
      if (!node && !group && !link) return;
      if (e.ctrlKey && e.altKey && !e.shiftKey && e.code === 'KeyC') {
        e.preventDefault();
        if (!node) return;
        const { bg, bold, shape } = node.style ?? {};
        copiedLook = { bg, bold, shape };
        onNotice('노드 모양을 복사했습니다. 다른 노드에서 Ctrl+Alt+V');
        return;
      }
      if (redrawing.current && (e.key === 'Enter' || e.key === 'Tab' || e.key === 'Escape')) {
        // The name box of this node is about to open: the key ends the name already typed.
        const name = inputRef.current?.held() ?? '';
        const naming = !!pending.current?.rename;
        if (name || (naming && e.key !== 'Tab')) {
          e.preventDefault();
          inputRef.current?.clear();
          if (pending.current) pending.current.rename = false;
          if (name && e.key !== 'Escape') commitName(id, name, e.key === 'Tab' ? 'child' : undefined);
          return;
        }
      }
      if (group || !node) {
        const held = !!inputRef.current?.held();
        if (e.key === 'Enter' || e.key === 'F2' || (e.key === ' ' && !held)) {
          e.preventDefault();
          startRename(id);
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && !held) {
          e.preventDefault();
          if (link) apply(changeLink(text, outline, link, null), false, [link.fromId]);
          else dissolve(id);
        } else if (/^Arrow/.test(e.key) && link) {
          e.preventDefault();
          selectNode(link.fromId, true);
        } else if (/^Arrow/.test(e.key) && group) {
          e.preventDefault();
          const first = groupsOf(nodesById.get(group.parentId) ?? outline, group.kind).find(
            (g) => g.name === group.name,
          );
          selectNode(`${group.parentId}/${first?.first ?? 0}`, true);
        } else if (e.key === 'Tab') e.preventDefault();
        else if (e.key.length === 1 || e.keyCode === 229) catchKeys();
        return;
      }
      if (e.ctrlKey || e.altKey) {
        let run: (() => void) | null = null;
        if (e.ctrlKey && !e.altKey && !e.shiftKey) {
          if (e.key === 'Enter') run = () => apply(addParent(text, outline, id, NEW_TOPIC), true);
          else if (e.code === 'KeyD') run = () => apply(duplicateNode(text, outline, id));
          else if (e.key === '/') run = () => toggleFold(id);
        } else if (e.altKey && !e.ctrlKey && !e.shiftKey) {
          if (e.key === 'ArrowUp') run = () => apply(shiftNode(text, outline, id, -1));
          else if (e.key === 'ArrowDown') run = () => apply(shiftNode(text, outline, id, 1));
        }
        if (run) {
          e.preventDefault();
          run();
        }
        return;
      }
      const arrows: Record<string, Direction> = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
      };
      if (e.key in arrows) {
        e.preventDefault();
        // Left of the root the map grows to the left: the arrows go where they point.
        const side = mapRef.current?.renderer.findNodeByUid(id)?.dir;
        const flip = side === 'left' && node.kind !== 'root';
        let direction = arrows[e.key];
        if (flip && direction === 'left') direction = 'right';
        else if (flip && direction === 'right') direction = 'left';
        let target = navigate(outline, id, direction);
        if (node.kind === 'root' && direction === 'left') {
          target = node.children.find((c) => mapRef.current?.renderer.findNodeByUid(c.id)?.dir === 'left')?.id ?? id;
        }
        const key = keys.get(id) ?? '';
        if (direction === 'right' && target !== id && collapsed.current.has(key)) {
          // Right on a collapsed node expands it first (as in XMind).
          collapsed.current.delete(key);
          notifyCollapsed(shared.current, foldListener.current);
          pending.current = { id: target, rename: false };
          panels.current.delete(key);
          redraw();
        } else if (redrawing.current) {
          pending.current = { id: target, rename: false }; // selected once the map is there
        } else {
          selectNode(target, true);
        }
      } else if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        reveal(id);
        apply(addChild(text, outline, id, NEW_TOPIC), true);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        apply(
          node.kind === 'root'
            ? addChild(text, outline, id, NEW_TOPIC)
            : addSibling(text, outline, id, NEW_TOPIC, e.shiftKey ? 'before' : 'after'),
          true,
        );
      } else if (e.key === 'F2' || e.key === ' ') {
        e.preventDefault();
        startRename(id);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (inputRef.current?.held()) return; // corrects the letters waiting there
        e.preventDefault();
        apply(deleteNodes(text, outline, [id]));
      } else if (e.key === 'Escape') {
        mapRef.current?.execCommand('CLEAR_ACTIVE_NODE');
      } else if (e.key.length === 1 || e.keyCode === 229) {
        // A letter while a button has the focus: it goes to the name box too.
        catchKeys();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    apply,
    selectNode,
    selectNodes,
    startRename,
    redraw,
    selectedNodes,
    isFocusedPane,
    reveal,
    toggleFold,
    catchKeys,
    commitName,
    gather,
    dissolve,
    applyStyle,
    markNodes,
    startLink,
    onNotice,
  ]);

  // Ctrl+C / X / V on nodes: the clipboard holds markdown, so it also works with other apps.
  useEffect(() => {
    const targets = (e: ClipboardEvent) => {
      if (isTextInput(e.target) || fullscreenRef.current || !isFocusedPane() || dialogOpen()) return [];
      if (window.getSelection()?.isCollapsed === false) return []; // text marked in a preview
      return selectedNodes().filter((id) => latest.current.nodesById.has(id));
    };
    const onCopy = (e: ClipboardEvent) => {
      const ids = targets(e);
      if (!ids.length || !e.clipboardData) return;
      const { text, outline } = latest.current;
      e.preventDefault();
      const clip = copyNodes(text, outline, ids);
      lastClip = { text: clip, from: viewState };
      e.clipboardData.setData('text/plain', clip);
      if (e.type === 'cut') apply(deleteNodes(text, outline, ids));
    };
    const onPaste = (e: ClipboardEvent) => {
      const ids = targets(e);
      const id = ids[ids.length - 1];
      if (!id) return;
      e.preventDefault();
      const { text, outline } = latest.current;
      const clip = e.clipboardData?.getData('text/plain') ?? '';
      // Office apps put a picture of the text next to it: text wins.
      const images = clip.trim() ? [] : imageFiles(e.clipboardData);
      if (images.length) return insertImagesSafely(id, images);
      const same = lastClip?.from === viewState && lastClip.text === clip.replace(/\r\n/g, '\n');
      const result = pasteNodes(text, outline, id, clip, same);
      if (!result) return;
      reveal(id);
      apply(result);
    };
    window.addEventListener('copy', onCopy);
    window.addEventListener('cut', onCopy);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('cut', onCopy);
      window.removeEventListener('paste', onPaste);
    };
  }, [apply, isFocusedPane, selectedNodes, reveal, insertImagesSafely, viewState]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (e.button === 2) beforeRightClick.current = selectedNodes();
      const at = e.target as Element;
      if (!mapElRef.current?.contains(at)) return; // the toolbar, a card…
      dragCancelled.current = false;
      const map = mapRef.current;
      if (!map) return;
      pressedAt.current = canvasPoint(map, e);
      const frame = at.closest<SVGGElement>('.mm-frame, .mm-link');
      const el = at.closest('g.smm-node');
      const hit = el && [...drawnNodes(map)].find(([, n]) => n.group?.node === el);
      pressed.current = frame?.dataset.group ?? frame?.dataset.link ?? hit?.[0] ?? null;
    };
    // On the window, before the listener of an open note: that saves, which clears the map.
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [selectedNodes]);

  // Image files dropped on the map: into the node under the pointer, else the selected one.
  useEffect(() => {
    const el = canvasRef.current!;
    const onDrop = (e: Event) => {
      const { x, y, images } = (e as CustomEvent<ImageDrop>).detail;
      const chosen = selectedNode();
      const { nodesById, outline } = latest.current;
      insertImagesSafely(nodeAt(x, y) ?? (chosen && nodesById.has(chosen) ? chosen : outline.id), images);
    };
    el.addEventListener(IMAGE_DROP, onDrop);
    return () => el.removeEventListener(IMAGE_DROP, onDrop);
  }, [insertImagesSafely, nodeAt, selectedNode]);

  // Hidden wheel diagnostics (Ctrl+Alt+W): what each wheel / touchpad event carried and
  // how it was taken, to tune wheelGestures.ts on real devices.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && (e.key === 'w' || e.key === 'W')) {
        e.preventDefault();
        wheelLogOn.current = !wheelLogOn.current;
        setWheelLog(wheelLogOn.current ? [] : null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const changeLayout = (value: Layout) => {
    setLayout(value);
    layoutRef.current = value;
    // Drawn from new data: reused nodes would keep the side of the root they were on.
    mapRef.current?.setLayout(value, true);
    redraw();
    try {
      localStorage.setItem(LAYOUT_KEY, value);
    } catch {
      // Not persisted; fine.
    }
  };

  const exportPng = () => {
    const map = mapRef.current;
    if (!map) return;
    const name = fileName.replace(/\.(md|markdown)$/i, '') + '.png';
    void mapToPng(map, theme)
      .then(async ({ png, missing }) => {
        const saved = await onExportPng(name, png);
        if (saved) onNotice(`저장했습니다: ${saved}${missing ? ` (인터넷 사진 ${missing}장은 빠짐)` : ''}`);
      })
      .catch((err) => onNotice(`PNG로 저장하지 못했습니다: ${String(err)}`));
  };
  // The nodes moved or are gone (a key, undo): the palette would change others.
  if (rename && rename.key !== keys.get(rename.id)) setRename(null);
  if (palette?.ids.some((id, i) => !parseGroupId(id) && keys.get(id) !== palette.keys[i])) setPalette(null);
  const paletteNodes = palette?.ids.flatMap((id) => nodesById.get(id) ?? []) ?? [];

  return (
    // Right-button drag pans the canvas, so the browser's context menu stays closed.
    <div className="mindmap" data-mm-theme={theme} ref={canvasRef} onContextMenu={(e) => e.preventDefault()}>
      {/* The library owns this element (destroy() clears its innerHTML); React content lives beside it. */}
      {/* The library reports a clicked node on a timer; a letter may be typed before that. */}
      <div className="mindmap-canvas" ref={mapElRef} onClick={catchKeys} />
      {wheelLog && (
        <div className="mindmap-wheel-debug" aria-label="휠 입력 진단">
          <div>휠 진단 (Ctrl+Alt+W로 닫기) · 종류 dx dy wheelDeltaY ctrl mode</div>
          {wheelLog.length === 0 ? <div>마인드맵 위에서 휠/터치패드를 움직여 보세요</div> : null}
          {wheelLog.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}
      <div className="mindmap-toolbar">
        <select value={layout} onChange={(e) => changeLayout(e.target.value as Layout)} aria-label="레이아웃">
          {LAYOUTS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select
          value={theme}
          onChange={(e) => {
            const value = e.target.value as MindMapThemeName;
            setTheme(value);
            saveMindMapTheme(value);
          }}
          aria-label="테마"
          title="마인드맵 테마"
        >
          {MIND_MAP_THEMES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button
          className="icon-btn"
          disabled={!selection.some(canStyle)}
          onClick={(e) => {
            if (palette) return setPalette(null);
            const box = canvasRef.current!.getBoundingClientRect();
            const r = e.currentTarget.getBoundingClientRect();
            openPalette(selection, r.right - box.left - PALETTE_SIZE.width, r.bottom - box.top + 6);
          }}
          title="선택한 노드의 색/스타일 (노드 우클릭)"
          aria-label="노드 색/스타일"
        >
          🎨
        </button>
        {(['sum', 'frame'] as const).map((kind) => (
          <button
            key={kind}
            className="icon-btn text"
            disabled={!selection.some((id) => id !== 'root' && canStyle(id))}
            onClick={() => gather(selection, kind)}
            title={
              kind === 'sum' ? '선택한 노드를 요약으로 묶기 (Ctrl+])' : '선택한 노드를 테두리로 묶기 (Ctrl+Shift+B)'
            }
          >
            {GROUP_NAME[kind]}
          </button>
        ))}
        <button
          className={`icon-btn text${linking ? ' on' : ''}`}
          disabled={!selection.some(canStyle)}
          onClick={() => (linking ? finishLink('') : startLink(selection))}
          title="선택한 노드에서 다른 노드로 관계선 긋기 (Ctrl+Shift+L)"
        >
          관계선
        </button>
        {movedByHand.length > 0 && (
          <button
            className="icon-btn text"
            onClick={() => apply(resetOffsets(text, outline, movedByHand, layout), false, selection)}
            title="Alt+끌기로 옮긴 노드를 모두 제자리로"
          >
            자동 정렬
          </button>
        )}
        <button className="icon-btn" onClick={() => mapRef.current?.view.fit()} title="전체 보기">
          <Icon name="fit" />
        </button>
        <button className="icon-btn text" onClick={exportPng} title="지도 전체를 PNG 그림으로 저장">
          PNG
        </button>
        <span className="icon-btn mindmap-help" title={SHORTCUTS} aria-label={SHORTCUTS}>
          ?
        </span>
      </div>
      {linking && (
        <div className="mindmap-hint" role="status">
          이을 노드를 클릭하세요 · 방향키로 골라 Enter · Esc: 취소
        </div>
      )}
      {note && noteNode && (
        <NotePopup
          key={note.key}
          title={noteNode.title}
          initial={noteNode.style?.note ?? ''}
          left={note.left}
          top={note.top}
          onSave={saveNote}
          onClose={(byMouse) => {
            setNote(null);
            // What was pressed is selected at once: a key may follow before any timer, and the
            // map drawn again has other elements, so the library may never see the click.
            if (byMouse) leaveFor(pressed.current);
            else selectNode(noteNode.id, false);
            setTimeout(catchKeys);
          }}
          handle={noteHandle}
        />
      )}
      {palette && parseLinkId(palette.ids[0]) && (
        <Popup label="관계선" left={palette.left} top={palette.top} onClose={() => setPalette(null)}>
          <div className="mm-palette-row">
            <button
              className="mm-chip"
              onClick={() => {
                setPalette(null);
                startRename(palette.ids[0]);
              }}
            >
              이름 쓰기
            </button>
            <button
              className="mm-chip"
              onClick={() => {
                setPalette(null);
                apply(changeLink(text, outline, parseLinkId(palette.ids[0])!, null));
              }}
            >
              관계선 지우기
            </button>
          </div>
        </Popup>
      )}
      {palette && parseGroupId(palette.ids[0]) && (
        <Popup label="묶음" left={palette.left} top={palette.top} onClose={() => setPalette(null)}>
          <div className="mm-palette-row">
            <button
              className="mm-chip"
              onClick={() => {
                setPalette(null);
                startRename(palette.ids[0]);
              }}
            >
              이름 바꾸기
            </button>
            <button
              className="mm-chip"
              onClick={() => {
                setPalette(null);
                dissolve(palette.ids[0]);
              }}
            >
              묶음 풀기
            </button>
          </div>
        </Popup>
      )}
      {palette && paletteNodes.length > 0 && (
        <StylePalette
          key={palette.ids.join()}
          style={paletteNodes[0].style ?? {}}
          hasChildren={paletteNodes.some((n) => n.children.length > 0)}
          canGather={paletteNodes.some((n) => n.kind !== 'root')}
          image={paletteNodes.length > 1 ? null : paletteNodes[0].images.length ? 'has' : 'none'}
          left={palette.left}
          top={palette.top}
          onApply={(patch, withDescendants) => applyStyle(palette.ids, patch, withDescendants)}
          onMark={(mark) => markNodes(palette.ids, mark)}
          onNote={paletteNodes.length > 1 ? null : () => openNote(palette.ids[0])}
          onLink={() => {
            setPalette(null);
            startLink(palette.ids);
          }}
          onResetPlace={
            palette.ids.some((id) => movedByHand.includes(id))
              ? () => apply(resetOffsets(text, outline, palette.ids, layout), false, palette.ids)
              : null
          }
          onGather={(kind) => {
            setPalette(null);
            gather(palette.ids, kind);
          }}
          onImages={(files) => {
            insertImagesSafely(palette.ids[0], files);
            setPalette(null);
          }}
          onRemoveImage={() => {
            apply(setNodeImage(text, outline, palette.ids[0], null));
            setPalette(null);
          }}
          onClose={() => setPalette(null)}
        />
      )}
      <NodeInput
        rename={rename}
        onTyping={() => {
          if (redrawing.current) return 'wait';
          const id = selectedNode();
          return !!id && startRename(id, true);
        }}
        onDone={finishRename}
        onUndo={onUndo}
        handle={inputRef}
      />
      {cards.map((card) => {
        const node = nodesById.get(card.id);
        if (!node) return null;
        return (
          <div key={card.id} className="mindmap-card" style={{ left: card.left, top: card.top }}>
            <div className="mindmap-card-header">
              <span>{node.title || '(빈 항목)'}</span>
              <button className="icon-btn" onClick={() => toggleCard(card.id)} title="닫기">
                <Icon name="close" />
              </button>
            </div>
            <div className="mindmap-card-body">
              <BlockList
                text={text}
                range={node.sectionRange}
                onEdit={onEdit}
                handle={(h: EditFlushHandle | null) => {
                  if (h) cardHandles.current.set(card.id, h);
                  else cardHandles.current.delete(card.id);
                }}
              />
            </div>
          </div>
        );
      })}
      {/* Gone from the document (deleted, or its heading removed): nothing to show. */}
      {fullscreen !== null && fullscreenNode && (
        <FullscreenPanel
          key={fullscreen}
          title={fullscreenNode.title || '(빈 항목)'}
          text={text}
          range={fullscreenNode.sectionRange}
          onEdit={onEdit}
          flushRef={fullscreenHandle}
          onClose={() => setFullscreen(null)}
        />
      )}
    </div>
  );
}

// ----- preview panel over the whole window (PRD M-16) ----------------------------------------

/**
 * A preview panel's section shown over the whole app window. Blocks are edited in
 * place as in Preview mode (double-click); Esc (when not editing) or ✕ closes it and
 * keeps any edit in progress.
 */
function FullscreenPanel({
  title,
  text,
  range,
  onEdit,
  flushRef,
  onClose,
}: {
  title: string;
  text: string;
  range: [number, number];
  onEdit: (edit: TextEdit) => void;
  /** Also the view's handle, so switching mode/file while editing here keeps the edit. */
  flushRef: React.RefObject<EditFlushHandle | null>;
  onClose: () => void;
}) {
  const close = useCallback(() => {
    flushRef.current?.flush();
    onClose();
  }, [flushRef, onClose]);
  useEffect(() => {
    // A block editor stops its own Esc (it ends editing there first).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  return (
    <div className="mindmap-fullscreen" role="dialog" aria-label={`${title} 전체 화면`}>
      <div className="mindmap-fullscreen-header">
        <span>{title}</span>
        <span className="mindmap-fullscreen-hint">블록 클릭: 편집 · Esc: 닫기</span>
        <button className="icon-btn" onClick={close} title="닫기 (Esc)" aria-label="전체 화면 닫기">
          <Icon name="close" />
        </button>
      </div>
      <div className="mindmap-fullscreen-body">
        <BlockList text={text} range={range} onEdit={onEdit} handle={flushRef} />
      </div>
    </div>
  );
}

// ----- rename box ---------------------------------------------------------------------------

interface NodeInputHandle {
  commit(): void;
  focus(): void;
  /** Letters typed before the name box could open. */
  held(): string;
  clear(): void;
}

/** How naming ended, when not with Enter: Tab (go on with a child) or a click elsewhere. */
type RenameEnd = 'child' | 'blur';

/**
 * The name box over a node: Enter / click away saves, Tab saves and adds a child, Esc cancels.
 * Between edits the same element stays in the page, invisible and focused, and waits for a
 * letter; replacing it when naming starts would break off the Korean letter being composed.
 */
function NodeInput({
  rename,
  onTyping,
  onDone,
  onUndo,
  handle,
}: {
  rename: Rename | null;
  /** A letter was typed on the selected node. False: it cannot be renamed; 'wait': the map is being redrawn. */
  onTyping: () => boolean | 'wait';
  onDone: (value: string | null, then?: RenameEnd) => void;
  /** Ctrl+Z in a box where nothing was changed: the box closes and the map takes the key. */
  onUndo: () => void;
  handle: Ref<NodeInputHandle>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const editing = useRef(false);
  /** The box the input is set up for; one that only moved keeps what was typed. */
  const opened = useRef<string | null>(null);
  const finish = (value: string | null, then?: RenameEnd) => {
    if (!editing.current) return;
    editing.current = false;
    inputRef.current!.value = '';
    onDone(value, then);
  };
  useImperativeHandle(handle, () => ({
    commit: () => finish(inputRef.current?.value ?? null),
    focus: () => inputRef.current?.focus({ preventScroll: true }),
    held: () => (editing.current ? '' : (inputRef.current?.value ?? '')),
    clear: () => {
      inputRef.current!.value = '';
    },
  }));
  useLayoutEffect(() => {
    const input = inputRef.current!;
    const box = rename && `${rename.id} ${rename.key}`;
    if (box === opened.current) return;
    opened.current = box;
    // Closed from outside: the document changed and the node is not there any more.
    if (!rename && editing.current) input.value = '';
    editing.current = !!rename;
    if (!rename || rename.typed) return;
    input.value = rename.initial;
    input.focus({ preventScroll: true });
    input.select();
  }, [rename]);
  const typing = () => {
    if (editing.current) return;
    const started = onTyping();
    if (started === 'wait') return;
    if (started) editing.current = true;
    else inputRef.current!.value = '';
  };
  return (
    <input
      ref={inputRef}
      className={rename ? 'mindmap-rename' : 'mindmap-key-catcher'}
      style={rename ? { left: rename.left, top: rename.top, width: rename.width, minHeight: rename.height } : undefined}
      data-key-catcher={rename ? undefined : ''}
      aria-label="주제 이름"
      autoComplete="off"
      spellCheck={false}
      tabIndex={rename ? undefined : -1}
      onCompositionStart={typing}
      onInput={typing}
      onKeyDown={(e) => {
        if (!editing.current) return; // the map's own keys
        const input = e.currentTarget;
        const ctrl = e.ctrlKey || e.metaKey;
        if (ctrl && !e.altKey && !e.nativeEvent.isComposing && (e.code === 'KeyZ' || e.code === 'KeyY')) {
          // The browser's own undo would go on in the document behind the box.
          e.preventDefault();
          e.stopPropagation();
          const initial = rename?.initial ?? '';
          if (input.value !== initial && !e.shiftKey && e.code === 'KeyZ') {
            input.value = initial;
            input.select();
          } else if (e.code === 'KeyZ' && !e.shiftKey) {
            finish(null);
            onUndo();
          }
          return;
        }
        // Ctrl+S, Ctrl+Tab… are the app's.
        if ((ctrl || e.altKey) && !/^(Key[ACVX]|Arrow.*|Home|End|Backspace|Delete)$/.test(e.code)) return;
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === 'Tab') {
          e.preventDefault();
          if (!e.shiftKey) finish(e.currentTarget.value, 'child');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value, 'blur')}
    />
  );
}

// ----- node content & theme ---------------------------------------------------------------

/**
 * The library measures every custom node's HTML on every redraw (one forced layout
 * per node: ~2 s for 1,000 nodes, PRD §6). A node's size depends only on its label,
 * images, weight and level, so sizes are cached by that key and a
 * redraw after an edit only measures new or renamed nodes.
 */
const measuredSizes = new Map<string, { width: number; height: number }>();
let measuringCached = false;
function cacheNodeMeasurements(node: MindMapNodeInstance) {
  if (measuringCached) return;
  measuringCached = true;
  const proto = Object.getPrototypeOf(node) as {
    measureCustomNodeContentSize: (content: HTMLElement) => { width: number; height: number };
  };
  const measure = proto.measureCustomNodeContentSize;
  proto.measureCustomNodeContentSize = function (this: unknown, content: HTMLElement) {
    const key = content.dataset?.measureKey;
    const hit = key ? measuredSizes.get(key) : undefined;
    if (hit) return hit;
    const size = measure.call(this, content);
    if (key && size.width > 0) measuredSizes.set(key, size);
    return size;
  };
}

function nodeButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.className = 'mm-node-btn';
  btn.textContent = label;
  btn.title = title;
  btn.setAttribute('aria-label', title);
  // Keep the library from treating the press as a node drag/select/rename.
  btn.addEventListener('mousedown', (e) => e.stopPropagation());
  btn.addEventListener('dblclick', (e) => e.stopPropagation());
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return btn;
}

interface NodeActions {
  onPreview: (id: string) => void;
  onTogglePanel: (id: string) => void;
  /** A panel was dragged to a new size (null: reset to the default size). */
  onResizePanel: (id: string, size: PanelSize | null) => void;
  /** An image was dragged to a new width (null: back to its own size). */
  onResizeImage: (id: string, width: number | null) => void;
  /** Open the panel's section over the whole window. */
  onFullscreen: (id: string) => void;
  onNote: (id: string) => void;
  /** Where the document's file is, for its local images (PRD P-16). */
  imageBase: () => ImageBase;
}

// Limits for a resized preview panel (CSS pixels at 100% zoom).
const PANEL_MIN = { width: 220, height: 120 };
const PANEL_MAX = { width: 1600, height: 1400 };
const clamp = (v: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, v)));

type ResizeEdge = 'right' | 'bottom' | 'corner';

/**
 * Handle that resizes a preview panel by dragging: its right edge (width), bottom
 * edge (height) or bottom-right corner (both). The panel, the foreignObject holding
 * it and the selection outline follow the pointer live; on release the size is
 * handed to the view, which lays the map out again around the new size.
 * Double-click puts the panel back to its default size.
 */
function createPanelResizeHandle(panel: HTMLElement, uid: string, actions: NodeActions, edge: ResizeEdge) {
  const handle = document.createElement('div');
  handle.className = `mm-panel-resize mm-panel-resize-${edge}`;
  handle.title = '드래그해서 크기 조절 (더블클릭: 기본 크기)';
  handle.setAttribute(
    'aria-label',
    { right: '프리뷰 창 폭 조절', bottom: '프리뷰 창 높이 조절', corner: '프리뷰 창 크기 조절' }[edge],
  );
  handle.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    actions.onResizePanel(uid, null);
  });
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    // Not a node drag / selection in the library.
    e.stopPropagation();
    e.preventDefault();
    const start = panel.getBoundingClientRect();
    // The map may be zoomed: screen pixels → panel pixels.
    const scale = start.width / panel.offsetWidth || 1;
    const startW = panel.offsetWidth;
    const startH = panel.offsetHeight;
    const holder = panel.closest('foreignObject');
    // The library's selection / hover outline around the node (drawn 3 px outside it).
    const outline = holder?.parentElement?.querySelector<SVGRectElement>('rect.smm-hover-node') ?? null;
    const pad = outline ? (Number(outline.getAttribute('width')) - Number(holder?.getAttribute('width'))) / 2 : 0;
    const size = { width: startW, height: startH };
    panel.classList.add('resizing');
    if (holder) holder.style.overflow = 'visible';
    const onMove = (ev: MouseEvent) => {
      if (edge !== 'bottom') {
        size.width = clamp(startW + (ev.clientX - e.clientX) / scale, PANEL_MIN.width, PANEL_MAX.width);
      }
      if (edge !== 'right') {
        size.height = clamp(startH + (ev.clientY - e.clientY) / scale, PANEL_MIN.height, PANEL_MAX.height);
      }
      applyPanelSize(panel, size);
      if (holder) {
        holder.setAttribute('width', String(Math.max(size.width, startW)));
        holder.setAttribute('height', String(Math.max(size.height, startH)));
      }
      if (outline && Number.isFinite(pad)) {
        outline.setAttribute('width', String(size.width + 2 * pad));
        outline.setAttribute('height', String(size.height + 2 * pad));
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      panel.classList.remove('resizing');
      if (size.width !== startW || size.height !== startH) actions.onResizePanel(uid, { ...size });
      else if (holder) holder.style.overflow = '';
    };
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
  });
  return handle;
}

/** An image inside a node, with a corner handle that resizes it (double-click: its own size). */
function createImage(image: ShownImage, uid: string, actions: NodeActions): HTMLElement {
  const box = document.createElement('div');
  box.className = 'mm-image' + (image.url ? '' : ' empty');
  box.style.width = `${image.width}px`;
  box.style.height = `${image.height}px`;
  if (!image.url) {
    box.textContent = image.missing ? '사진 없음' : '사진 여는 중…';
    if (image.missing) box.title = `이미지를 찾을 수 없습니다: ${image.src}`;
    return box;
  }
  const img = document.createElement('img');
  img.src = image.url;
  img.alt = image.alt;
  img.draggable = false;
  const handle = document.createElement('div');
  handle.className = 'mm-image-resize';
  handle.title = '드래그해서 사진 크기 조절 (더블클릭: 원래 크기)';
  handle.setAttribute('aria-label', '사진 크기 조절');
  handle.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    actions.onResizeImage(uid, null);
  });
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    // Not a node drag / selection in the library.
    e.stopPropagation();
    e.preventDefault();
    // The map may be zoomed: screen pixels → image pixels.
    const scale = box.getBoundingClientRect().width / box.offsetWidth || 1;
    const holder = box.closest('foreignObject');
    let width = image.width;
    if (holder) holder.style.overflow = 'visible';
    box.classList.add('resizing');
    const onMove = (ev: MouseEvent) => {
      width = clamp(image.width + (ev.clientX - e.clientX) / scale, IMAGE_WIDTH.min, IMAGE_WIDTH.max);
      box.style.width = `${width}px`;
      box.style.height = `${(image.height * width) / image.width}px`;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      box.classList.remove('resizing');
      if (width !== image.width) actions.onResizeImage(uid, width);
      else if (holder) holder.style.overflow = '';
    };
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
  });
  box.append(img, handle);
  return box;
}

/** Screen box of a node's own content (without the selection outline drawn around it). */
function contentRect(node: MindMapNodeInstance | null | undefined) {
  if (!node) return null;
  return (node.group.node.querySelector('foreignObject') ?? node.group.node).getBoundingClientRect();
}

function applyPanelSize(panel: HTMLElement, size: PanelSize) {
  panel.style.width = `${size.width}px`;
  panel.style.height = `${size.height}px`;
  panel.classList.add('sized');
}

/** A node shown as a preview panel: its title, a button back to a plain node, and the rendered section. */
function createPanelContent(node: MindMapNodeInstance, html: string, actions: NodeActions) {
  const { onTogglePanel, onFullscreen } = actions;
  const uid = String(node.getData('uid'));
  const panel = document.createElement('div');
  panel.className = 'mm-panel';
  const size = node.getData('panelSize') as PanelSize | undefined;
  if (size) applyPanelSize(panel, size);
  const header = document.createElement('div');
  header.className = 'mm-panel-header';
  const title = document.createElement('span');
  title.textContent = String(node.getData('text'));
  header.appendChild(title);
  const tools = document.createElement('span');
  tools.className = 'mm-panel-tools';
  tools.append(
    nodeButton('⛶', '창 전체로 크게 보기 (편집 가능)', () => onFullscreen(uid)),
    nodeButton('⤺', '노드로 되돌리기 (하위 노드 다시 보기)', () => onTogglePanel(uid)),
  );
  header.appendChild(tools);
  const body = document.createElement('div');
  body.className = 'markdown-body mm-panel-body';
  body.innerHTML = html; // rendered by remark-rehype without raw HTML (safe)
  showLocalImages(body, actions.imageBase());
  // Inside the panel: scroll and select text instead of dragging the node or zooming the map.
  body.addEventListener('mousedown', (e) => e.stopPropagation());
  body.addEventListener('dblclick', (e) => e.stopPropagation());
  body.addEventListener('wheel', (e) => {
    // A pinch (Ctrl+wheel) still zooms the map; scrolling scrolls the panel when it can.
    if (!e.ctrlKey && !e.metaKey && body.scrollHeight > body.clientHeight) e.stopPropagation();
  });
  panel.append(
    header,
    body,
    createPanelResizeHandle(panel, uid, actions, 'right'),
    createPanelResizeHandle(panel, uid, actions, 'bottom'),
    createPanelResizeHandle(panel, uid, actions, 'corner'),
  );
  return panel;
}

function createNodeContent(node: MindMapNodeInstance, actions: NodeActions): HTMLElement {
  const { onPreview, onTogglePanel } = actions;
  cacheNodeMeasurements(node);
  const panelHtml = node.getData('panelHtml');
  if (typeof panelHtml === 'string') return createPanelContent(node, panelHtml, actions);
  const isRoot = (node as unknown as { isRoot: boolean }).isRoot;
  const wrap = document.createElement('div');
  const bold = !!node.getData('bold');
  const level = isRoot ? 'root' : node.getData('level') === 1 ? 'second' : '';
  const summary = parseGroupId(String(node.getData('uid'))) ? 'summary' : '';
  const partBold = !bold && !!node.getData('partBold');
  const colored = !!node.getData('colored');
  wrap.className = [
    'mm-node',
    level,
    summary,
    bold ? 'bold' : '',
    partBold ? 'part-bold' : '',
    colored ? 'colored' : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (colored) wrap.style.color = ON_COLOR_TEXT;
  const uid = String(node.getData('uid'));
  const text = String(node.getData('text'));
  const html = node.getData('html') as string | undefined;
  const images = (node.getData('images') as ShownImage[] | undefined) ?? [];
  const sizes = images.map((i) => `${i.width}x${i.height}`).join();
  const marks = (node.getData('marks') as string[] | undefined) ?? [];
  const note = node.getData('note') as string | undefined;
  const extras = `${marks.length}${note ? 'n' : ''}`;
  wrap.dataset.measureKey = `${level || summary}|${bold ? 'b' : ''}|${sizes}|${extras}|${html ? `<${html}` : text}`;
  let row = wrap;
  if (images.length) {
    wrap.classList.add('with-image');
    row = document.createElement('div');
    row.className = 'mm-node-row';
    wrap.append(...images.map((i) => createImage(i, uid, actions)), row);
  }
  const label = document.createElement('span');
  if (html)
    label.innerHTML = html; // from labelHtml: no HTML of the document
  else label.textContent = text;
  row.append(...marks.map(createMark));
  if (text) row.appendChild(label);
  if (note) {
    const button = nodeButton('📝', '메모 보기 (F4)', () => actions.onNote(uid));
    button.className = 'mm-note-btn';
    button.title = note;
    row.append(button);
  }
  if (node.getData('hasPreview')) {
    // Beside the node, over the line to its parent, and only while the node is pointed at
    // or selected: they take no room in the map.
    const buttons = document.createElement('div');
    buttons.className = 'mm-node-btns' + (isRoot ? ' below' : node.dir === 'left' ? ' right' : '');
    buttons.append(
      nodeButton('📄', '하위 내용 미리보기', () => onPreview(uid)),
      nodeButton('▣', '하위 내용을 포함한 프리뷰로 변경', () => onTogglePanel(uid)),
    );
    wrap.append(buttons);
  }
  return wrap;
}

// ----- style palette ---------------------------------------------------------------------------

/** Must match .mm-palette in styles.css (height: the tallest it gets). */
const PALETTE_SIZE = { width: 258, height: 420 };
/** Must match .mm-note in styles.css. */
const NOTE_SIZE = { width: 300, height: 220 };

/**
 * Color / bold / shape for one node (or its subtree). Every click applies at once
 * as one edit to the markdown (one undo step).
 */
function StylePalette({
  style,
  hasChildren,
  canGather,
  image,
  left,
  top,
  onApply,
  onMark,
  onNote,
  onLink,
  onResetPlace,
  onGather,
  onImages,
  onRemoveImage,
  onClose,
}: {
  style: NodeStyle;
  hasChildren: boolean;
  canGather: boolean;
  /** Whether the node has an image; null: several nodes, no image buttons. */
  image: 'has' | 'none' | null;
  left: number;
  top: number;
  /** Only the listed fields change; an undefined one is cleared. */
  onApply: (patch: NodeStyle, withDescendants: boolean) => void;
  onMark: (mark: string) => void;
  /** Null for several nodes. */
  onNote: (() => void) | null;
  onLink: () => void;
  /** Null when the node is where the layout puts it. */
  onResetPlace: (() => void) | null;
  onGather: (kind: GroupKind) => void;
  onImages: (images: DroppedImage[]) => void;
  onRemoveImage: () => void;
  onClose: () => void;
}) {
  const [withDescendants, setWithDescendants] = useState(false);
  const set = (patch: NodeStyle) => onApply(patch, withDescendants);
  return (
    <Popup label="노드 색/스타일" left={left} top={top} onClose={onClose}>
      <div className="mm-palette-label">색</div>
      <div className="mm-palette-colors">
        <button
          className={`mm-swatch none${!style.bg ? ' on' : ''}`}
          title="색 없음"
          aria-label="색 없음"
          onClick={() => set({ bg: undefined })}
        />
        {NODE_COLORS.map(([color, name]) => (
          <button
            key={color}
            className={`mm-swatch${style.bg === color ? ' on' : ''}`}
            style={{ background: color }}
            title={name}
            aria-label={name}
            onClick={() => set({ bg: color })}
          />
        ))}
      </div>
      <div className="mm-palette-label">모양</div>
      <div className="mm-palette-row">
        {NODE_SHAPES.map(([shape, name]) => (
          <button
            key={shape}
            className={`mm-chip shape-${shape}${style.shape === shape ? ' on' : ''}`}
            onClick={() => set({ shape: style.shape === shape ? undefined : shape })}
            aria-pressed={style.shape === shape}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="mm-palette-row">
        <button
          className={`mm-chip${style.bold ? ' on' : ''}`}
          onClick={() => set({ bold: style.bold ? undefined : true })}
          aria-pressed={!!style.bold}
        >
          <b>굵게</b>
        </button>
        <button className="mm-chip" onClick={() => set({ bg: undefined, bold: undefined, shape: undefined })}>
          초기화
        </button>
      </div>
      <div className="mm-palette-label">마커</div>
      {MARKS.map((kind) => (
        <div key={kind.name} className="mm-palette-marks" role="group" aria-label={kind.name}>
          {kind.marks.map(([id]) => {
            const { className, text, part } = markLook(id);
            const on = !!style.marks?.includes(id);
            return (
              <button
                key={id}
                className={`mm-mark-btn${on ? ' on' : ''}`}
                title={markName(id)}
                aria-label={markName(id)}
                aria-pressed={on}
                onClick={() => onMark(id)}
              >
                <span className={className} style={part ? ({ '--part': part } as CSSProperties) : undefined}>
                  {text}
                </span>
              </button>
            );
          })}
        </div>
      ))}
      <div className="mm-palette-row">
        {onNote && (
          <button className="mm-chip" onClick={onNote} title="F4">
            {style.note ? '메모 고치기' : '메모'}
          </button>
        )}
        <button className="mm-chip" onClick={onLink} title="Ctrl+Shift+L">
          관계선
        </button>
        {onResetPlace && (
          <button className="mm-chip" onClick={onResetPlace} title="Alt+끌기로 옮긴 위치를 되돌리기">
            제자리로
          </button>
        )}
      </div>
      {canGather && (
        <div className="mm-palette-row">
          <button className="mm-chip" onClick={() => onGather('sum')} title="Ctrl+]">
            요약으로 묶기
          </button>
          <button className="mm-chip" onClick={() => onGather('frame')} title="Ctrl+Shift+B">
            테두리로 묶기
          </button>
        </div>
      )}
      {image && (
        <div className="mm-palette-row">
          <label className="mm-chip mm-file">
            {image === 'has' ? '사진 바꾸기' : '사진 넣기'}
            <input
              type="file"
              accept="image/*"
              multiple={image === 'none'}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                if (files.length) onImages(files.map(fromFile));
              }}
            />
          </label>
          {image === 'has' && (
            <button className="mm-chip" onClick={onRemoveImage}>
              사진 빼기
            </button>
          )}
        </div>
      )}
      {hasChildren && (
        <label className="mm-palette-check">
          <input type="checkbox" checked={withDescendants} onChange={(e) => setWithDescendants(e.target.checked)} />
          하위 노드에도 적용
        </label>
      )}
    </Popup>
  );
}

/** The note of a node: saved when it is closed (Esc, Ctrl+Enter, a click outside) or the view goes away. */
function NotePopup({
  title,
  initial,
  left,
  top,
  onSave,
  onClose,
  handle,
}: {
  title: string;
  initial: string;
  left: number;
  top: number;
  onSave: (value: string) => void;
  onClose: (byMouse: boolean) => void;
  handle: Ref<{ save: () => void }>;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const save = () => {
    const value = ref.current?.value ?? initial;
    if (value.trim() !== initial.trim()) onSave(value);
  };
  useImperativeHandle(handle, () => ({ save }));
  const close = (byMouse = false) => {
    save();
    onClose(byMouse);
  };
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    // With nothing left to undo here, the browser's undo would go on in the document behind.
    const onBeforeInput = (e: InputEvent) => {
      if (!e.inputType.startsWith('history') || e.target === el) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('beforeinput', onBeforeInput, true);
    return () => window.removeEventListener('beforeinput', onBeforeInput, true);
  }, []);
  return (
    <Popup label="메모" left={left} top={top} onClose={close}>
      <div className="mm-palette-label">메모 · {title || '사진'}</div>
      <textarea
        ref={ref}
        className="mm-note"
        defaultValue={initial}
        maxLength={5000}
        aria-label="메모"
        placeholder="이 노드에 대한 메모 (비우면 지워집니다)"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Tab') e.preventDefault(); // there is nothing else to go to in the note
          if (e.key !== 'Enter' || !e.ctrlKey) return;
          e.preventDefault();
          close();
        }}
      />
    </Popup>
  );
}

/** A small window over the map; a click outside or Esc closes it. */
function Popup({
  label,
  left,
  top,
  onClose,
  children,
}: {
  label: string;
  left: number;
  top: number;
  onClose: (byMouse: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose(false);
      }
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      className="mm-palette"
      style={{ left, top }}
      role="dialog"
      aria-label={label}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
}
