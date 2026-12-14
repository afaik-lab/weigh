// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * This review, set against the last one.
 *
 * The question a second run has to answer is not "what do I find" but "what
 * became of what was found before" — resolved, still there, or not something
 * this run is in a position to say. This is the vocabulary that answer is given
 * in, and the whole reason 2.1 anchored a finding's identity to the code rather
 * than to a line number or the model's wording.
 *
 * The answer comes from the continuation review: `Continuation` decides whether
 * this run is one and tells the model what it is ruling on, `OutcomeSet` joins
 * the answer back to the findings and keeps whatever was not resolved in front
 * of the reader, and `Reconciliation` is what the report and the record carry.
 *
 * A deterministic pass over the tree was built for this first and dropped. It
 * could not see a defect fixed anywhere but where it was reported, and a second
 * mechanism that defers to the model whenever they disagree is maintenance paid
 * to be overruled.
 */
export { RECONCILED, continuationOutputSchema, outcomeSchema, reconciledSchema, reportedOutcomeSchema } from './schema.js';
export type { ContinuationOutput, OutcomeJson, ReconciledJson, ReconciledStatus, ReportedOutcome } from './schema.js';
export { Continuation } from './continuation.js';
export { NewFindingBar } from './new-finding-bar.js';
export { Outcome } from './outcome.js';
export { OutcomeSet } from './outcome-set.js';
export { Reconciliation } from './reconciliation.js';
