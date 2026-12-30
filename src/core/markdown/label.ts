import type { ElementContent, Root as HastRoot } from 'hast';
import { toHtml } from 'hast-util-to-html';
import type { PhrasingContent, Root } from 'mdast';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { isLineBreak } from './lineBreak';
import { htmlInline, isColorTag, rehypeTextColor } from './textColor';

/**
 * The label of a mind map node: as plain text, and as HTML with the bold, italic, struck,
 * code and coloured text it has in Preview (PRD M-21). Links and images inside it are
 * only text: a click on a node selects it. Other raw HTML stays readable as it is typed.
 */

export function labelText(kids: PhrasingContent[]): string {
  return kids.map(plain).join('');
}

function plain(kid: PhrasingContent): string {
  if (kid.type === 'break') return ' ';
  if (kid.type === 'html') return isColorTag(kid.value) ? '' : isLineBreak(kid.value) ? ' ' : kid.value;
  if (kid.type === 'image' || kid.type === 'imageReference') return kid.alt ?? '';
  if ('value' in kid) return kid.value;
  return 'children' in kid ? labelText(kid.children) : '';
}

const FORMATS = ['strong', 'emphasis', 'delete', 'inlineCode', 'break'];

/** Whether a label looks different from its plain text. */
export function isFormatted(kids: PhrasingContent[]): boolean {
  return kids.some(
    (k) =>
      FORMATS.includes(k.type) ||
      (k.type === 'html' && (isColorTag(k.value) || isLineBreak(k.value))) ||
      ('children' in k && isFormatted(k.children)),
  );
}

const toHast = unified()
  .use(remarkRehype, { handlers: { html: htmlInline } })
  .use(rehypeTextColor);

/** Safe to inject: made of the formats above and escaped text only. */
export function labelHtml(kids: PhrasingContent[]): string {
  const root: Root = { type: 'root', children: [{ type: 'paragraph', children: simple(kids) }] };
  const hast = toHast.runSync(root) as HastRoot;
  const paragraph = hast.children.find((c) => c.type === 'element');
  return paragraph ? toHtml(paragraph.children as ElementContent[]) : '';
}

function simple(kids: PhrasingContent[]): PhrasingContent[] {
  return kids.flatMap((k): PhrasingContent[] => {
    if (k.type === 'link' || k.type === 'linkReference') return simple(k.children);
    if (k.type === 'html' && (isColorTag(k.value) || isLineBreak(k.value))) return [k];
    if (k.type === 'strong' || k.type === 'emphasis' || k.type === 'delete')
      return [{ ...k, children: simple(k.children) }];
    if (k.type === 'text' || k.type === 'inlineCode' || k.type === 'break') return [k];
    return [{ type: 'text', value: plain(k) }];
  });
}

/** Whether only a part of the label is bold. */
export function isPartlyBold(kids: PhrasingContent[]): boolean {
  const seen = { bold: false, normal: false };
  const walk = (list: PhrasingContent[], bold: boolean) => {
    for (const k of list) {
      if ('children' in k) walk(k.children, bold || k.type === 'strong');
      else if (plain(k).trim()) seen[bold ? 'bold' : 'normal'] = true;
    }
  };
  walk(kids, false);
  return seen.bold && seen.normal;
}
