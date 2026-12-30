import type { Heading, List, ListItem, Node, PhrasingContent, RootContent } from 'mdast';
import { isFormatted, labelText } from '../markdown/label';
import { parseMarkdown } from '../markdown/parse';
import { parseStyleComment, type NodeStyle } from './nodeStyle';

/** [start, end) character offsets into the markdown source. */
export type Range = [number, number];

/** An image at the end of a node's label: `## 제목 ![](images/a.png)`. */
export interface NodeImage {
  /** As written in the markdown. */
  src: string;
  alt: string;
  range: Range;
}

export interface OutlineNode {
  /** Index path from the root ("root", "root/0", "root/0/2"). Stable while the structure is unchanged. */
  id: string;
  kind: 'root' | 'heading' | 'listItem';
  /** Heading level for headings (virtual root = 0), parent depth + 1 for list items. */
  depth: number;
  /** One-line label without markdown syntax. */
  title: string;
  /** Source of the label. null for a virtual root (file name) or an empty list item. */
  titleRange: Range | null;
  /** Just the label text inside the title (no `#`, `-` or `[ ]` syntax). null when the label is empty or virtual. */
  labelRange: Range | null;
  /** The label's parsed content, without the images and style comment that end it. */
  content: PhrasingContent[];
  /** The same when some of it is bold, coloured… (see markdown/label.ts), else null. */
  rich: PhrasingContent[] | null;
  /** Images after the label text; the mind map draws them inside the node (PRD M-17). */
  images: NodeImage[];
  /** Mind-map style from an `<!-- mm:... -->` comment at the end of the label (PRD D-9), else null. */
  style: NodeStyle | null;
  /** Source of that comment. */
  styleRange: Range | null;
  /** Task list state of a list item (`- [x]` / `- [ ]`), otherwise null. */
  task: boolean | null;
  /** This node, its body and all descendants. */
  sectionRange: Range;
  /** Content that belongs to this node but is not a child node (paragraphs, code, tables…). */
  bodyRanges: Range[];
  children: OutlineNode[];
}

/**
 * Builds the mind-map tree of a markdown document (PRD §4, decisions D-1 ~ D-4).
 *
 * - Root: the first block if it is the document's only `#` heading, otherwise a
 *   virtual root named `fallbackTitle` (D-3).
 * - Headings nest by level; a skipped level (`#` then `###`) nests directly (D-4).
 * - List items become child nodes of the section they are in; nested lists become
 *   their children, other content inside an item is its body (D-1).
 * - Everything else is body of the nearest node; a document without headings or
 *   lists is a single root with a body (D-2).
 */
export function buildOutline(markdown: string, fallbackTitle: string): OutlineNode {
  const hit = outlineCache.find((e) => e.fallbackTitle === fallbackTitle && e.markdown === markdown);
  if (hit) return hit.tree;
  const tree = buildOutlineUncached(markdown, fallbackTitle);
  outlineCache.unshift({ markdown, fallbackTitle, tree });
  outlineCache.length = Math.min(outlineCache.length, 3);
  return tree;
}

// Recent results: the mind map asks for the outline of the same text more than once per edit.
// The returned tree is shared, so callers must not modify it.
const outlineCache: { markdown: string; fallbackTitle: string; tree: OutlineNode }[] = [];

function buildOutlineUncached(markdown: string, fallbackTitle: string): OutlineNode {
  const blocks = parseMarkdown(markdown).children;
  const h1s = blocks.filter((b) => b.type === 'heading' && b.depth === 1);
  const rootHeading = h1s.length === 1 && blocks[0] === h1s[0] ? (blocks[0] as Heading) : null;

  const root: OutlineNode = {
    id: 'root',
    kind: 'root',
    depth: rootHeading ? 1 : 0,
    title: rootHeading ? headingTitle(rootHeading) : fallbackTitle,
    titleRange: rootHeading ? rangeOf(rootHeading) : null,
    ...(rootHeading ? labelParts(markdown, rootHeading.children) : NO_LABEL),
    task: null,
    sectionRange: [0, markdown.length],
    bodyRanges: [],
    children: [],
  };

  // Open heading sections, innermost last. Each closes when a heading of the same or higher level starts.
  const stack: OutlineNode[] = [root];
  const closeUntil = (depth: number, at: number) => {
    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) {
      stack.pop()!.sectionRange[1] = at;
    }
  };

  for (const block of blocks) {
    if (block === rootHeading) continue;
    const parent = stack[stack.length - 1];
    if (block.type === 'heading') {
      const [start] = rangeOf(block);
      closeUntil(block.depth, start);
      const node: OutlineNode = {
        id: '',
        kind: 'heading',
        depth: block.depth,
        title: headingTitle(block),
        titleRange: rangeOf(block),
        ...labelParts(markdown, block.children),
        task: null,
        sectionRange: [start, markdown.length],
        bodyRanges: [],
        children: [],
      };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    } else if (block.type === 'list') {
      parent.children.push(...listNodes(markdown, block, parent.depth));
    } else {
      parent.bodyRanges.push(rangeOf(block));
    }
  }
  closeUntil(0, markdown.length);

  assignIds(root);
  return root;
}

function listNodes(markdown: string, list: List, parentDepth: number): OutlineNode[] {
  return list.children.map((item) => listItemNode(markdown, item, parentDepth + 1));
}

function listItemNode(markdown: string, item: ListItem, depth: number): OutlineNode {
  const [first, ...rest] = item.children;
  const hasTitle = first?.type === 'paragraph';
  // An item without a name whose line is just the style comment: markdown reads that as a block.
  const style = first?.type === 'html' ? parseStyleComment(first.value.trimEnd()) : null;
  const [at] = style ? rangeOf(first) : [0];
  const label = hasTitle
    ? labelParts(markdown, first.children)
    : style && first.type === 'html'
      ? { ...NO_LABEL, style, styleRange: [at, at + first.value.trimEnd().length] as Range }
      : NO_LABEL;
  const node: OutlineNode = {
    id: '',
    kind: 'listItem',
    depth,
    title: checkbox(item) + (hasTitle ? inlineTitle(first.children) : ''),
    titleRange: hasTitle ? rangeOf(first) : null,
    ...label,
    task: item.checked ?? null,
    sectionRange: rangeOf(item),
    bodyRanges: [],
    children: [],
  };
  for (const child of hasTitle || style ? rest : item.children) {
    if (child.type === 'list') node.children.push(...listNodes(markdown, child, depth));
    else node.bodyRanges.push(rangeOf(child));
  }
  return node;
}

function assignIds(node: OutlineNode) {
  node.children.forEach((child, i) => {
    child.id = `${node.id}/${i}`;
    assignIds(child);
  });
}

const NO_LABEL = { labelRange: null, content: [], rich: null, images: [], style: null, styleRange: null };

/** A trailing `<!-- mm:... -->` comment of a label, or null. */
function styleCommentOf(kids: PhrasingContent[]) {
  const last = kids[kids.length - 1];
  if (last?.type !== 'html') return null;
  const style = parseStyleComment(last.value);
  return style ? { style, range: rangeOf(last) } : null;
}

/** A label's inline content split into its text and the images and style comment that end it. */
function splitLabel(kids: PhrasingContent[]) {
  const comment = styleCommentOf(kids);
  let end = comment ? kids.length - 1 : kids.length;
  const images: NodeImage[] = [];
  for (let i = end - 1; i >= 0; i--) {
    const kid = kids[i];
    if (kid.type === 'image') {
      images.unshift({ src: kid.url, alt: kid.alt ?? '', range: rangeOf(kid) });
      end = i;
    } else if (kid.type !== 'text' || kid.value.trim()) break;
  }
  return { content: kids.slice(0, end), images, comment };
}

/** Where the parts of a label are in the source (without the heading/list syntax). */
function labelParts(markdown: string, kids: PhrasingContent[]) {
  const { content, images, comment } = splitLabel(kids);
  let labelRange: Range | null = null;
  if (content.length) {
    const start = rangeOf(content[0])[0];
    let end = rangeOf(content[content.length - 1])[1];
    while (end > start && /\s/.test(markdown[end - 1])) end--;
    if (end > start) labelRange = [start, end];
  }
  const rich = isFormatted(content) ? content : null;
  return { labelRange, content, rich, images, style: comment?.style ?? null, styleRange: comment?.range ?? null };
}

/** One-line label text without markdown syntax, the images at its end or a style comment. */
function inlineTitle(kids: PhrasingContent[]): string {
  return oneLine(labelText(splitLabel(kids).content));
}

function headingTitle(heading: Heading): string {
  return inlineTitle(heading.children);
}

function checkbox(item: ListItem): string {
  if (item.checked === true) return '☑ ';
  if (item.checked === false) return '☐ ';
  return '';
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function rangeOf(node: Node | RootContent): Range {
  return [node.position!.start.offset!, node.position!.end.offset!];
}

/** Source text of a range. */
export const sliceRange = (markdown: string, [start, end]: Range) => markdown.slice(start, end);

/** True when the node has anything to show in its preview card. */
export const hasPreview = (node: OutlineNode) => node.bodyRanges.length > 0 || node.children.length > 0;

/** Every node of the tree, parents before children. */
export function allNodes(root: OutlineNode): OutlineNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

/** Deepest node whose section contains `offset` (used to re-find a node after an edit). */
export function findNodeAtOffset(root: OutlineNode, offset: number): OutlineNode {
  for (const child of root.children) {
    const [start, end] = child.sectionRange;
    if (offset >= start && offset < end) return findNodeAtOffset(child, offset);
  }
  return root;
}
