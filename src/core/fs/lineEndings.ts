/**
 * Line endings of a file. The app works on `\n` text: the Editor (CodeMirror) counts a
 * `\r\n` as one character, so offsets taken from `\r\n` text (Preview, MindMap) would point
 * elsewhere in its document. A file is read as `\n` text and written back with the line
 * ending it had, so a Windows file stays `\r\n` (PRD P-9).
 */
export type LineEnding = '\n' | '\r\n';

/** The mark some Windows programs put at the start of a file; not part of the text, but kept. */
const BOM = '\uFEFF';

/** The text with `\n` line endings, and what to write it back with. */
export function splitLineEndings(raw: string): { text: string; eol: LineEnding; bom: boolean } {
  const eol: LineEnding = raw.includes('\r\n') ? '\r\n' : '\n';
  const bom = raw.startsWith(BOM);
  return { text: (bom ? raw.slice(1) : raw).replace(/\r\n?/g, '\n'), eol, bom };
}

/** `\n` text written with `eol` (and the mark, if the file had it). */
export function withLineEndings(text: string, eol: LineEnding, bom = false): string {
  return (bom ? BOM : '') + (eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text);
}
