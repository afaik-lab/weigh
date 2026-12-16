// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Rulings, written to a file a tester can read and then choose to send.
 *
 * Rulings on findings in real repositories are the best data there is on
 * whether a review is right. They are also private. So this writes a file and
 * stops: nothing leaves the machine unless the tester sends it.
 *
 * The file is the eval harness's golden set, in the harness's own format, so
 * nothing has to convert it.
 *
 * One class each: `ExportedRuling` is one entry, `RulingCollector` joins the
 * ledger to the stored reviews, `RulingExport` is the file, and `schema.ts`
 * is the format they and the harness agree on.
 */
export {
  RULINGS_FORMAT,
  RULINGS_VERSION,
  exportedRulingSchema,
  rulingExportSchema,
} from './schema.js';
export type { ExportedCodeJson, ExportedRulingJson, RulingExportJson } from './schema.js';
export { ExportedRuling } from './exported-ruling.js';
export { RulingExport } from './ruling-export.js';
export { RulingCollector } from './ruling-collector.js';
export type { RulingExportOptions } from './ruling-export.js';
