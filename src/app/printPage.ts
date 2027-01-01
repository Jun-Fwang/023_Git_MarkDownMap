import { renderBlocks } from '../core/markdown/blocks';
import { showLocalImages, type ImageBase } from './localImages';
import { applyColumnWidths, loadColumnWidths } from './modes/tableEditing';

/** Images that take longer than this (a slow site) are left out. */
const IMAGES_MS = 10_000;

/** An address or the like that would push its table off the paper. */
const LONG_WORD = /\S{25}/;

/** Shown, or known to be missing. */
const isReady = (img: HTMLImageElement) =>
  img.complete && (img.dataset.localSrc === undefined || img.dataset.shownSrc !== undefined);

/**
 * Puts the whole document on a page that only print styles show (`.print-page`), as Preview
 * renders it, with nothing folded, and runs `print` while it is there (PRD C-26).
 */
export async function withPrintPage<T>(
  doc: { text: string; title: string; base: ImageBase },
  print: () => T | Promise<T>,
): Promise<T> {
  const page = document.createElement('article');
  page.className = 'print-page markdown-body';
  page.innerHTML = renderBlocks(doc.text)
    .map((b) => b.html)
    .join('');
  // Widths are kept for the document's own tables, not those in a callout.
  page.querySelectorAll<HTMLTableElement>(':scope > table').forEach((table, i) => {
    const widths = loadColumnWidths(doc.base.docPath, i);
    if (widths?.length !== table.rows[0]?.cells.length) return;
    // The widths set in Preview, as shares: a table wider than the paper is made to fit.
    applyColumnWidths(table, widths);
    const all = widths.reduce((sum, w) => sum + w, 0);
    table.style.width = `min(${all}px, 100%)`;
    table.querySelectorAll('col').forEach((col, n) => (col.style.width = `${(widths[n] / all) * 100}%`));
  });
  for (const cell of page.querySelectorAll('th, td'))
    if (LONG_WORD.test(cell.textContent)) cell.classList.add('long-word');
  const title = document.title;
  document.body.append(page);
  document.title = doc.title; // the PDF's title, and the name the print dialog offers
  try {
    showLocalImages(page, doc.base);
    const images = [...page.querySelectorAll('img')];
    for (const until = Date.now() + IMAGES_MS; !images.every(isReady) && Date.now() < until;)
      await new Promise((r) => setTimeout(r, 30));
    return await print();
  } finally {
    page.remove();
    document.title = title;
  }
}
