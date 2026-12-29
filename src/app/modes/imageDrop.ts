import { baseName, fileSystem } from '../../core/fs';
import { imageType } from '../../core/markdown/images';

/** An image on its way into the mind map: pasted, dropped or picked. */
export interface DroppedImage {
  name: string;
  /** MIME type. */
  type: string;
  /** Where it is on disk, when known. */
  path?: string;
  bytes: () => Promise<Uint8Array>;
}

/** Event the window's drop handler sends to the mind map under the pointer. */
export const IMAGE_DROP = 'mm-image-drop';
export interface ImageDrop {
  x: number;
  y: number;
  images: DroppedImage[];
}

/** Hands images to the mind map at a point of the window. False when there is none. */
export function dropImagesAt(x: number, y: number, images: DroppedImage[]): boolean {
  const map = document.elementFromPoint(x, y)?.closest('.mindmap');
  if (!map) return false;
  map.dispatchEvent(new CustomEvent<ImageDrop>(IMAGE_DROP, { detail: { x, y, images } }));
  return true;
}

export const fromFile = (file: File): DroppedImage => ({
  name: file.name,
  type: file.type,
  bytes: async () => new Uint8Array(await file.arrayBuffer()),
});

export const fromPath = (path: string): DroppedImage => ({
  name: baseName(path),
  type: imageType(path) ?? '',
  path,
  bytes: () => fileSystem.readImage(path),
});

/** The images in a clipboard or a drop (read at once: the browser empties it afterwards). */
export const imageFiles = (data: DataTransfer | null): DroppedImage[] =>
  [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/')).map(fromFile);
