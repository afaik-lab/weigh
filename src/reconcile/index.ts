/**
 * This review, set against the last one.
 *
 * The question a second run has to answer is not "what do I find" but "what
 * became of what was found before" — resolved, still there, or not something
 * this run is in a position to say. This is the vocabulary that answer is given
 * in, and the whole reason 2.1 anchored a finding's identity to the code rather
 * than to a line number or the model's wording.
 *
 * Who produces it is the continuation review: a second review of a branch is
 * handed the findings the last one left and rules on them in the same call that
 * reports new ones. Nothing here judges — a deterministic pass over the tree was
 * built for that and dropped, because it could not see a defect fixed anywhere
 * but where it was reported.
 */
export { RECONCILED, outcomeSchema, reconciledSchema } from './schema.js';
export type { OutcomeJson, ReconciledJson, ReconciledStatus } from './schema.js';
export { Outcome } from './outcome.js';
export { Reconciliation } from './reconciliation.js';
