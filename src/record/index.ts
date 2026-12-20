// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A review, after the run that produced it has ended.
 *
 * Everything in P2 treated a review as something that happened and was then
 * printed. Three things need one that outlives its process: reconciliation has
 * to compare this run against the last one, a correction has to name a finding
 * from a review someone has already read, and a standalone refute has to rule
 * on findings nobody is re-deriving. So a review is written down, and this is
 * the only part of Weigh that knows where and in what shape.
 *
 * The stored shape *is* the `--json` shape, with an id and a timestamp. Two
 * serialisations of one review would drift, and the drift would be invisible
 * until something read the wrong one.
 *
 * One class each: `ReviewRecord` writes, `StoredReview` reads, `ReviewStore`
 * decides where — and `schema.ts` is what the three of them agree on.
 */
export { RECORD_VERSION, reviewRecordSchema } from './schema.js';
export type { ReviewRecordJson } from './schema.js';
export { ReviewRecord } from './review-record.js';
export type { RunNotes } from './review-record.js';
export { StoredReview } from './stored-review.js';
export { ReviewStore } from './store.js';
