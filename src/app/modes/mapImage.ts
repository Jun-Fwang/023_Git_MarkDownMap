import type MindMap from 'simple-mind-map';

/** The whole mind map as a PNG file (PRD M-19). */

const MARGIN = 40;
const XHTML = 'http://www.w3.org/1999/xhtml';
/** Canvas limits of Chromium, with some room. */
const MAX_SIDE = 16000;
const MAX_AREA = 120e6;

/** `missing`: images the browser may not read (from another site), left empty. */
export async function mapToPng(map: MindMap, theme: string): Promise<{ png: Uint8Array; missing: number }> {
  const source = map.draw.node;
  const box = source.getBBox();
  const x = Math.floor(box.x) - MARGIN;
  const y = Math.floor(box.y) - MARGIN;
  const width = Math.ceil(box.width) + 2 * MARGIN;
  const height = Math.ceil(box.height) + 2 * MARGIN;
  const scale = Math.min(2, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));

  const draw = source.cloneNode(true) as SVGGElement;
  draw.removeAttribute('transform');
  draw.removeAttribute('style');
  draw.querySelectorAll('.active').forEach((el) => el.classList.remove('active'));
  draw.querySelectorAll('.smm-hover-node, .mm-node-btns, .mm-image-resize').forEach((el) => el.remove());
  const missing = inlineImages(source, draw, scale);
  draw.querySelectorAll('.smm-expand-btn').forEach((el) => !el.textContent?.trim() && el.remove());
  // The library's own notes, in a namespace the new picture does not know: it would not open.
  draw.querySelectorAll('*').forEach((el) => {
    for (const { name } of [...el.attributes]) if (name.startsWith('svgjs:')) el.removeAttribute(name);
  });

  // An SVG picture sees nothing of the page: it gets the page's own style sheets.
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
  svg.setAttribute('class', 'mindmap');
  svg.dataset.mmTheme = theme;
  const page = getComputedStyle(document.body);
  const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
  svg.dataset.theme = dark ? 'dark' : 'light';
  svg.setAttribute('style', `font: 14px ${page.fontFamily.replace(/"/g, "'")}; color: ${page.color}`);
  const css = document.createElementNS(XHTML, 'style');
  css.textContent = pageStyles();
  svg.append(css, draw);

  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const g = canvas.getContext('2d')!;
  g.fillStyle = page.backgroundColor;
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('지도가 너무 큽니다');
  return { png: new Uint8Array(await blob.arrayBuffer()), missing };
}

function pageStyles(): string {
  return [...document.styleSheets]
    .map((sheet) => {
      try {
        return [...sheet.cssRules].map((r) => r.cssText).join('\n');
      } catch {
        return ''; // from another site
      }
    })
    .join('\n');
}

/** Puts the pixels of every shown image into the copy; returns how many could not be read. */
function inlineImages(source: Element, copy: Element, scale: number): number {
  let missing = 0;
  const copies = copy.querySelectorAll('img');
  source.querySelectorAll('img').forEach((img, i) => {
    const canvas = document.createElement('canvas');
    const width = Math.min(img.naturalWidth, Math.max(1, Math.round(img.offsetWidth * scale)));
    canvas.width = width;
    canvas.height = Math.max(1, Math.round((width * img.naturalHeight) / (img.naturalWidth || 1)));
    try {
      if (!img.complete || !img.naturalWidth) throw new Error('not loaded');
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      copies[i].src = canvas.toDataURL('image/png');
    } catch {
      copies[i].removeAttribute('src');
      missing++;
    }
  });
  return missing;
}
