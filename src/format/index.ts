// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Turning a stored review into something a person reads.
 *
 * `Palette` is the terminal's colour, `ReviewRenderer` lays out the terminal
 * report, and `layout.ts` fits plain text to a width.
 */
export { Palette } from './palette.js';
export { ReviewRenderer } from './review-renderer.js';
export type { RunFooter } from './review-renderer.js';
export { ellipsise, packSegments, wrap } from './layout.js';
