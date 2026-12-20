// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Turning a stored review into something a person reads.
 *
 * `ReviewView` reads the facts out of a record once. `FooterRows` words the
 * terminal's footer, and `RunDetails` words the run the way the Orca panel does. Each format lays them out: `TextFormat` for a terminal, through
 * `ReviewRenderer` and its `Palette`, `MarkdownFormat` for a page, with a
 * `Locator` deciding where each location leads, and `JsonFormat` for the
 * record itself. `Formats` finds one by the name `--format` takes. `layout.ts` fits plain text to
 * a width; `MarkdownText` makes the model's prose safe to put in markdown.
 */
export type { ReviewFormat } from './review-format.js';
export { ReviewView } from './review-view.js';
export type { CoverageFiles } from './review-view.js';
export { RunDetails } from './run-details.js';
export type { RunDetailRow } from './run-details.js';
export { ReconciledView } from './reconciled-view.js';
export type { ReconciledLine } from './reconciled-view.js';
export { TextFormat } from './text-format.js';
export { JsonFormat } from './json-format.js';
export { FORMAT_NAMES, Formats } from './formats.js';
export type { FormatName } from './formats.js';
export { MarkdownFormat } from './markdown-format.js';
export type { MarkdownSection, MarkdownSectionKind } from './markdown-format.js';
export { MarkdownText } from './markdown-text.js';
export type { Locator } from './locator.js';
export { PlainLocator } from './plain-locator.js';
export { Palette } from './palette.js';
export { ReviewRenderer } from './review-renderer.js';
export { FooterRows } from './footer-rows.js';
export type { RunFooter } from './footer-rows.js';
export { ellipsise, packSegments, wrap } from './layout.js';
