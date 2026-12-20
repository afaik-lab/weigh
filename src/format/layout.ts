// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Fitting plain text to a terminal width: wrapping, packing and trimming. */

/**
 * Greedy pack of pre-formed segments.
 *
 * A footer row is several facts joined by a separator, not prose. Folding it
 * on spaces puts the break inside "2,171 out"; folding it on the separator
 * keeps each fact whole.
 */
export function packSegments(segments: readonly string[], width: number, separator = ' · '): string[] {
  // A continued line ends with the separator, so it has to leave room for one
  // — the width was checked before that was appended, which put the line one
  // or two columns over whenever the break landed exactly on the boundary.
  // Only the last line, which is never continued, may use the full width.
  const trailing = separator.trimEnd();
  const lines: string[] = [];
  let line = '';

  segments.forEach((segment, i) => {
    const candidate = line === '' ? segment : line + separator + segment;
    const budget = i === segments.length - 1 ? width : width - trailing.length;
    if (line !== '' && candidate.length > budget) {
      lines.push(line + trailing);
      line = segment;
    } else line = candidate;
  });

  if (line) lines.push(line);
  return lines;
}

/** Greedy wrap. Words longer than the width are left alone rather than cut. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\n{2,}/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let line = '';
    for (const word of words) {
      if (line === '') line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
    lines.push('');
  }
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Trims to fit, keeping the end — the tail of a path is what identifies it. */
export function ellipsise(text: string, width: number, keep: 'head' | 'tail' = 'head'): string {
  if (text.length <= width) return text;
  if (width <= 1) return '…';
  return keep === 'head' ? text.slice(0, width - 1) + '…' : '…' + text.slice(text.length - width + 1);
}
