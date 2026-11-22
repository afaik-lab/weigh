// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What a human said about a finding.
 *
 * A review that is read and forgotten is a linter with opinions. The cycle
 * this subsystem exists for is: nimbus reports, a person answers — by fixing
 * it, or by saying why they will not — and that answer changes the next review.
 * This is the half that records the answer. Two things consume it: a refute
 * pass that may stand on a ruling, and promotion, which turns the reason
 * behind a disputed finding into a claim the reviewer is told before it forms
 * a view — so the finding is never born rather than filtered forever.
 *
 * The taxonomy in `schema.ts` is the load-bearing part, not the storage. Four
 * of its five labels are a "no", and they do not mean the same thing: two say
 * the finding was never true, two concede it is true and decline to act now.
 * Only the first two may ever kill a finding.
 *
 * One class each: `FollowUp` reads the words, `Correction` is one ruling,
 * `Corrections` decides where they live, `CorrectionSet` is the rulings in
 * force over one review, `Promotion` writes what one teaches into repository
 * knowledge — and `schema.ts` is what they agree on.
 */
export { CORRECTION_LABELS, CORRECTION_VERSION, LABEL_RULES, correctionSchema } from './schema.js';
export type { CorrectionJson, CorrectionLabel, LabelRule } from './schema.js';
export { Correction } from './correction.js';
export type { CorrectionInput } from './correction.js';
export { FollowUp } from './follow-up.js';
export type { Attribution, FindingRef } from './follow-up.js';
export { Corrections } from './ledger.js';
export { CorrectionSet } from './correction-set.js';
export { Promotion } from './promotion.js';
