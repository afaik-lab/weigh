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

/**
 * What the run spent and how it was set up.
 *
 * Every field is optional and unknown keys pass through. This block was
 * stored untyped until the report could be printed again from the record, and
 * a record from any earlier build has to stay readable: it is the baseline the
 * next review of its branch stands on.
 */
const runSchema = z.looseObject({
  model: z.string().optional(),
  effort: z.string().optional(),
  channel: z.string().optional(),
  nudges: z.number().optional(),
  durationMs: z.number().optional(),
  usage: z
    .looseObject({
      inputTokens: z.number().optional(),
      outputTokens: z.number().optional(),
      cachedTokens: z.number().optional(),
      /** Every token the run used, cached and cache writes included. Absent on an older record. */
      totalTokens: z.number().optional(),
      cost: z.number().optional(),
      modelCalls: z.number().optional(),
    })
    .optional(),
  /** The floor below which findings were withheld. */
  confidenceFloor: z.number().optional(),
  /** The floor a re-review held new findings to. */
  rereviewConfidenceFloor: z.number().optional(),
  /** One line on what the review was told about the repository. Absent when nothing was recalled. */
  recalled: z.string().optional(),
});

const stoppedSchema = z.object({
  reason: z.enum(['cost', 'steps', 'error']),
  detail: z.string(),
});

/**
 * What a refute pass did. Typed loosely for the reason `run` is: it was stored
 * untyped, and older records have to keep loading.
 */
const refutedSchema = z.looseObject({
  dropped: z.number().optional(),
  kept: z.number().optional(),
  /** Findings carried from the last review, which the pass was not shown. */
  carried: z.number().optional(),
  stopped: stoppedSchema.optional(),
});

/**
 * What a stored review has to contain to be one.
 *
 * Validated on the way in. The verdict is checked for being an object and
 * otherwise passed through: see `StoredReview.toJSON`. It is checked when it is
 * read, by `Verdict.fromJSON`, so a record with a damaged one still loads as a
 * baseline.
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
    /** Whether `changed` counts the files since the last review rather than the whole branch. */
    sinceLastReview: z.boolean().optional(),
  }),
  run: runSchema,
  refuted: refutedSchema.optional(),
  /** This review set against the one before it. Absent when there was none. */
  reconciled: reconciledSchema.optional(),
});

export type ReviewRecordJson = z.infer<typeof reviewRecordSchema>;
