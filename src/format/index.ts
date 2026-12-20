// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Turning a stored review into something a person reads.
 *
 * `ReviewView` reads the facts out of a record once. Each format lays them out:
 * `TextFormat` for a terminal, through `ReviewRenderer` and its `Palette`.
 * `layout.ts` fits plain text to a width.
 */
export type { ReviewFormat } from './review-format.js';
export { ReviewView } from './review-view.js';
export { ReconciledView } from './reconciled-view.js';
export type { ReconciledLine } from './reconciled-view.js';
export { TextFormat } from './text-format.js';
export { Palette } from './palette.js';
export { ReviewRenderer } from './review-renderer.js';
export type { RunFooter } from './review-renderer.js';
export { ellipsise, packSegments, wrap } from './layout.js';
