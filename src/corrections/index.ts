/**
 * What a human said about a finding.
 *
 * A review that is read and forgotten is a linter with opinions. The cycle
 * this subsystem exists for is: nimbus reports, a person answers — by fixing
 * it, or by saying why they will not — and that answer changes the next review.
 * This is the half that records the answer. Two later slices consume it: a
 * refute pass that may stand on a ruling, and promotion, which turns "that is
 * how we do it here" into a claim the reviewer is told before it forms a view.
 *
 * The taxonomy in `schema.ts` is the load-bearing part, not the storage. Four
 * of its five labels are a "no", and they do not mean the same thing: two say
 * the finding was never true, two concede it is true and decline to act now.
 * Only the first two may ever kill a finding.
 *
 * One class each: `FollowUp` reads the words, `Correction` is one ruling,
 * `Corrections` decides where they live — and `schema.ts` is what they agree on.
 */
export { CORRECTION_LABELS, CORRECTION_VERSION, LABEL_RULES, correctionSchema } from './schema.js';
export type { CorrectionJson, CorrectionLabel, LabelRule } from './schema.js';
export { Correction } from './correction.js';
export type { CorrectionInput } from './correction.js';
export { FollowUp } from './follow-up.js';
export type { Attribution, FindingRef } from './follow-up.js';
export { Corrections } from './ledger.js';
