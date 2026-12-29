import { describe, expect, it } from 'vitest';
import { imageFileName } from './nodeImages';

describe('imageFileName', () => {
  const now = new Date(2026, 11, 30, 5, 7, 9);
  it('names a capture by its time', () => {
    expect(imageFileName('image.png', 'image/png', now)).toBe('image-20261230-050709.png');
    expect(imageFileName('', 'image/jpeg', now)).toBe('image-20261230-050709.jpg');
  });
  it('keeps a file name, without characters a link would have to escape', () => {
    expect(imageFileName('여름 휴가 (1).JPG', 'image/jpeg', now)).toBe('여름-휴가-1.jpg');
    expect(imageFileName('../a#b.png', 'image/png', now)).toBe('a-b.png');
  });
  it('refuses other files', () => {
    expect(imageFileName('a.exe', '', now)).toBeNull();
    expect(imageFileName('a.tiff', 'image/tiff', now)).toBeNull();
  });
});
