// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from 'zod';
import { GROUNDS, reportedFindingSchema } from '../findings.js';
import { reconciledSchema } from '../reconcile/schema.js';

/**
 * The shape a stored review has on disk.
 *
 * Declared rather than implied by whatever wrote it, because this is a wire
 * format: a later build reads it, a human can edit it, and a shape that exists
 * only inside the method that produced it changes without anyone noticing.
 */

/** The record's version, so a loader refuses one it cannot read rather than guessing. */
export const RECORD_VERSION = 1;

/**
 * A finding as it is stored: what the model reported, plus the anchor.
 *
 * The anchor is the part that matters on the way back in. `id` travels with it
 * for anyone reading the file by eye, but it is recomputed on load rather than
 * trusted — see `StoredReview.findings`.
 */
const storedFindingSchema = reportedFindingSchema.extend({
  id: z.string().min(1),
  anchor: z.string(),
});

const storedSuppressionSchema = z.object({
  finding: storedFindingSchema,
  // `answered` was added inside version 1 rather than over a bump. Widening
  // the values a field may hold keeps every record already on disk readable.
  // A bump would orphan all of them, so every branch would lose the baseline
  // its next review stands on — to guard a build that no longer exists. The
  // version is owed when a record gains or loses a field, not a value.
  ground: z.enum([...GROUNDS, 'confidence', 'answered', 'rereview']),
  reason: z.string().nullable(),
});

const stoppedSchema = z.object({
  reason: z.enum(['cost', 'steps', 'error']),
  detail: z.string(),
});

/**
 * What a stored review has to contain to be one.
 *
 * Validated on the way in. The blocks nothing here rebuilds — the verdict, the
 * run accounting, what a refute pass did — are checked for being objects and
 * otherwise passed through: see `StoredReview.toJSON`.
 */
export const reviewRecordSchema = z.object({
  version: z.literal(RECORD_VERSION),
  id: z.string().min(1),
  /**
   * When the record was written, which is the end of the run.
   *
   * The id carries when it started, so the two are minutes apart on a long
   * review rather than redundant — and `run.durationMs` brackets the same
   * span from the other end.
   */
  at: z.string().min(1),
  repo: z.object({
    /** Where the review was read from — a workspace, often disposable. */
    root: z.string(),
    /** The repository the review is *about*. What a later run is keyed to. */
    target: z.string(),
    branch: z.string().nullable(),
    base: z.string(),
    baseSha: z.string(),
    headSha: z.string().nullable(),
    mergeBase: z.string(),
    uncommitted: z.boolean(),
  }),
  summary: z.string(),
  verdict: z.record(z.string(), z.unknown()),
  stopped: stoppedSchema.optional(),
  findings: z.array(storedFindingSchema),
  suppressed: z.array(storedSuppressionSchema).optional(),
  coverage: z.object({
    changed: z.number(),
    opened: z.array(z.string()),
    unopened: z.array(z.string()),
    ratio: z.number(),
  }),
  run: z.record(z.string(), z.unknown()),
  refuted: z.record(z.string(), z.unknown()).optional(),
  /** This review set against the one before it. Absent when there was none. */
  reconciled: reconciledSchema.optional(),
});

export type ReviewRecordJson = z.infer<typeof reviewRecordSchema>;
