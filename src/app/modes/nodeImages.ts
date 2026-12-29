import { IMAGE_WIDTH } from '../../core/outline/nodeStyle';
import type { NodeImage } from '../../core/outline/outline';
import { isRemoteSrc } from '../../core/markdown/images';
import { localImageUrl, type ImageBase } from '../localImages';

/**
 * Images drawn inside mind-map nodes (PRD M-17). The library lays the map out from each
 * node's size, so an image's own size must be known before its node is drawn: until it is
 * loaded a placeholder is shown, and the map is drawn once more when it is ready.
 */
export interface ShownImage {
  src: string;
  alt: string;
  /** null: still loading, or not found (`missing`). */
  url: string | null;
  missing: boolean;
  /** Shown size in CSS pixels. */
  width: number;
  height: number;
}

interface Loaded {
  url: string | null;
  width: number;
  height: number;
  /** A failure is looked at again after this time (the file may turn up, or the network). */
  retryAt?: number;
}

const RETRY_MS = 5000;

/** Largest size an image gets without a width of its own. */
const FIT = 240;
const PLACEHOLDER = { width: 120, height: 60 };

const loaded = new Map<string, Loaded>();
const waiting = new Map<string, Set<() => void>>();

const keyOf = (src: string, base: ImageBase) => (isRemoteSrc(src) ? src : `${base.docPath}\n${base.rootPath}\n${src}`);

/** An image was written after it may have been looked for: look again next time. */
export function forgetNodeImage(src: string, base: ImageBase) {
  loaded.delete(keyOf(src, base));
}

function measure(url: string): Promise<Loaded> {
  return new Promise((resolve) => {
    const img = new Image();
    // An SVG without a size of its own reports 0.
    img.onload = () => resolve({ url, width: img.naturalWidth || FIT, height: img.naturalHeight || FIT });
    img.onerror = () => resolve({ url: null, width: 0, height: 0 });
    img.src = url;
  });
}

function load(key: string, src: string, base: ImageBase, onReady: () => void) {
  const others = waiting.get(key);
  if (others) {
    others.add(onReady);
    return;
  }
  waiting.set(key, new Set([onReady]));
  const url = isRemoteSrc(src) ? Promise.resolve(src) : localImageUrl(src, false, base);
  void url
    .then((u) => (u ? measure(u) : { url: null, width: 0, height: 0 }))
    .then((image) => {
      const failedBefore = loaded.has(key);
      loaded.set(key, image.url ? image : { ...image, retryAt: Date.now() + RETRY_MS });
      const ready = waiting.get(key);
      waiting.delete(key);
      if (image.url || !failedBefore) ready?.forEach((fn) => fn());
    });
}

/** What to draw for an image now; `onReady` is called when a better answer is available. */
export function shownImage(
  image: NodeImage,
  width: number | undefined,
  base: ImageBase,
  onReady: () => void,
): ShownImage {
  const key = keyOf(image.src, base);
  const hit = loaded.get(key);
  const shown = { src: image.src, alt: image.alt };
  if (!hit || (hit.retryAt && Date.now() > hit.retryAt)) load(key, image.src, base, onReady);
  if (!hit?.url) return { ...shown, url: null, missing: !!hit, ...PLACEHOLDER };
  const scale = width ? width / hit.width : Math.min(1, FIT / hit.width, FIT / hit.height);
  const w = Math.max(IMAGE_WIDTH.min, Math.round(hit.width * scale));
  return {
    ...shown,
    url: hit.url,
    missing: false,
    width: w,
    height: Math.max(1, Math.round((hit.height * w) / hit.width)),
  };
}

/** Extension for a pasted image's type. */
const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
};

const two = (n: number) => String(n).padStart(2, '0');

/**
 * File name for a new image. Captures get the time they were pasted; the browser calls
 * every one of them "image.png". Characters that need escaping in a markdown link go.
 */
export function imageFileName(name: string, type: string, now = new Date()): string | null {
  const given = /^(.*)\.([a-z0-9]+)$/i.exec(name);
  const ext =
    EXTENSIONS[type] ??
    (given && Object.values(EXTENSIONS).includes(given[2].toLowerCase()) ? given[2].toLowerCase() : null);
  if (!ext) return null;
  const stem = (given?.[1] ?? name)
    .replace(/[\\/:*?"<>|()[\]#%&\s]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  if (stem && stem !== 'image') return `${stem}.${ext}`;
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`;
  return `image-${day}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.${ext}`;
}
