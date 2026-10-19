import { z } from 'zod';

/**
 * What a reconciliation says, as a stored review carries it.
 *
 * Its own file because it is a wire format two modules have to agree on: the
 * reconciler produces it and the record stores it, and a shape declared inside
 * whichever one happened to write it first changes without the other noticing.
 */

/**
 * What became of a finding between two reviews.
 *
 * Four, and the fourth is the one that matters. `fixed` is a claim about the
 * code — the problem is gone — and there are runs in no position to make it: one
 * that never opened the file, or one that stopped before it had finished
 * looking. Those produce `unverified` rather than a fix nobody checked.
 *
 * `superseded` is not a softer `fixed`. It means the code the finding pointed
 * at changed and this run reports the same kind of problem in the same file: the
 * claim stands, under a new fingerprint, because the old one named code that is
 * no longer there.
 */
export const RECONCILED = ['open', 'superseded', 'fixed', 'unverified'] as const;
export type ReconciledStatus = (typeof RECONCILED)[number];

export const outcomeSchema = z.object({
  /** The prior finding's fingerprint — its name across runs. */
  id: z.string().min(1),
  status: z.enum(RECONCILED),
  /** One line a human can check the status against. */
  reason: z.string(),
  path: z.string(),
  line: z.number().int().positive(),
  title: z.string(),
  /** What this run reported in its place, when the claim moved. */
  restatedAs: z.string().optional(),
});

export const reconciledSchema = z.object({
  /** The id of the review this one was compared against. */
  against: z.string().min(1),
  /** When that review was, ISO 8601. */
  at: z.string().min(1),
  outcomes: z.array(outcomeSchema),
  /** Fingerprints reported for the first time this run. */
  new: z.array(z.string()),
});

export type OutcomeJson = z.infer<typeof outcomeSchema>;
export type ReconciledJson = z.infer<typeof reconciledSchema>;
