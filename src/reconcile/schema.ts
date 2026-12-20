// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from 'zod';
import { evidenceSchema, reviewOutputSchema, SEVERITIES } from '../findings.js';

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
 *
 * `answered` is the one status about what people said rather than what the
 * code does. Someone ruled the finding intentional or incorrect, and the review
 * found their reason holds. It takes the finding out of the report, and only
 * when that ruling is on record — see `OutcomeSet.match`. Added inside record
 * version 1, as `answered` was added to suppressions: a wider set of values
 * keeps every record on disk readable.
 */
export const RECONCILED = ['open', 'superseded', 'fixed', 'unverified', 'answered'] as const;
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
  /**
   * The prior finding's severity, so a report printed again can colour it.
   *
   * Optional, like `since`: older records lack it, and a reader falls back to
   * the finding that restated it.
   */
  severity: z.enum(SEVERITIES).optional(),
  /** What this run reported in its place, when the claim moved. */
  restatedAs: z.string().optional(),
  /**
   * The code the ruling rests on, when it rests on any.
   *
   * A fix nobody can point at is a finding deleted on the model's word, so
   * `fixed` is only accepted with something here — see `OutcomeSet.match`.
   */
  evidence: z.array(evidenceSchema).optional(),
});

export const reconciledSchema = z.object({
  /** The id of the review this one was compared against. */
  against: z.string().min(1),
  /** When that review was, ISO 8601. */
  at: z.string().min(1),
  /**
   * The commit that review was at, when this run was shown only what changed
   * after it. Absent when it was shown the whole branch.
   *
   * Optional rather than a new record version: older records simply lack it,
   * and lacking it means what it always meant — the whole branch was read.
   */
  since: z.string().min(1).optional(),
  outcomes: z.array(outcomeSchema),
  /** Fingerprints reported for the first time this run. */
  new: z.array(z.string()),
  /**
   * How many rulings this run re-reviewed the same commit for, when it did.
   *
   * Absent on any other continuation. Optional for the reason `since` is.
   */
  rulings: z.number().int().positive().optional(),
});

export type OutcomeJson = z.infer<typeof outcomeSchema>;
export type ReconciledJson = z.infer<typeof reconciledSchema>;

/**
 * A ruling on one finding the review was handed.
 *
 * `reportedOutcomeSchema` is to `Outcome` what `reportedFindingSchema` is to
 * `Finding`: what the model is allowed to say, before anything has been checked
 * about it. The fingerprint is how an answer is matched to the finding it is
 * about, and it is the one string the model has to reproduce exactly.
 */
export const reportedOutcomeSchema = z.object({
  fingerprint: z.string().min(1).describe('The id printed above the finding you are ruling on — copy it exactly'),
  status: z
    .enum(RECONCILED)
    .describe(
      'open: still there as described. superseded: still there, but the code moved — also report it as a new finding. fixed: this change removed it. unverified: you could not tell. answered: someone ruled it intentional or incorrect, and their reason holds.',
    ),
  reason: z
    .string()
    .min(1)
    .describe('One line a human can check: name the code that settles it, not your conclusion about it'),
  evidence: z
    .array(evidenceSchema)
    .describe('The lines that justify this ruling — what fixed it, or what shows it standing. Required to call it fixed.'),
});

/**
 * What a continuation review returns: the review, plus a ruling on each finding
 * it was handed.
 *
 * One schema rather than a second call. The model is reading the whole change
 * either way, and asking afterwards whether the last review's findings are
 * still there would pay a second time for the same reading.
 */
export const continuationOutputSchema = reviewOutputSchema.extend({
  outcomes: z
    .array(reportedOutcomeSchema)
    .describe('One entry per finding you were handed, keyed by its fingerprint.'),
});

export type ReportedOutcome = z.infer<typeof reportedOutcomeSchema>;
export type ContinuationOutput = z.infer<typeof continuationOutputSchema>;
