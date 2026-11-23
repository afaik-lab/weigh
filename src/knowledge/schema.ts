// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from 'zod';

/**
 * The contract between everything that writes repository knowledge.
 *
 * Three actors produce it — a priming agent that explores a repository before
 * any review, retrieval during a review, and Weigh writing back what it
 * learned — so the shape is the thing that has to be specified. Two writers
 * diverge the first time either side changes a field, which is also why none of
 * them talks to the store directly: they all go through `weigh context`.
 */

/** What kind of claim this is. */
export const KINDS = ['architecture', 'convention', 'invariant', 'hotspot', 'glossary'] as const;
export type Kind = (typeof KINDS)[number];

/**
 * Who produced a claim.
 *
 * `correction` is a human ruling that taught something — the only source whose
 * sentence a person wrote themselves. Added to the values this field may hold
 * rather than over a version, because the metadata has no version and a claim
 * written before a value existed still parses. It is worth telling apart from
 * the other two: a claim Weigh inferred can be re-derived, and one a human
 * typed cannot.
 */
export const SOURCES = ['priming', 'review', 'correction'] as const;
export type ClaimSource = (typeof SOURCES)[number];

/**
 * What a writer supplies.
 *
 * Evidence is required, and that is the whole design holding itself honest:
 * context goes stale silently, and an agent confidently describing an
 * architecture that was refactored away is worse than one with no context at
 * all. A claim that cites nothing cannot be checked, so it is not accepted.
 */
export const claimInputSchema = z.object({
  kind: z.enum(KINDS),
  statement: z.string().min(1).describe('One sentence, true of the repository rather than of a change'),
  evidence: z
    .array(z.string().min(1))
    .min(1)
    .describe('Where it can be checked: `path`, or `path:12-40` for a range'),
  applies: z
    .array(z.string().min(1))
    .optional()
    .describe('Globs this claim governs, or ["*"] for a rule that holds everywhere in the repository'),
  confidence: z.number().min(0).max(1).optional(),
  provenance: z
    .object({
      source: z.enum(SOURCES).optional(),
      commit: z.string().optional(),
      at: z.string().optional(),
    })
    .optional(),
});

/**
 * Before the rename to Weigh, claims were marked `nimbus: 'claim'`. Stores
 * written then still hold them, so they are read back as if marked `weigh`;
 * the next update writes the new marker.
 */
function fromNimbusMarker(metadata: unknown): unknown {
  if (typeof metadata !== 'object' || metadata === null) return metadata;
  const { nimbus, ...rest } = metadata as Record<string, unknown>;
  if (nimbus !== 'claim' || 'weigh' in rest) return metadata;
  return { ...rest, weigh: 'claim' };
}

/** What travels with a claim in the store, and is read back as the claim. */
const claimMetadataObject = z.object({
  weigh: z.literal('claim'),
  kind: z.enum(KINDS),
  /**
   * The sentence itself, kept here as well as in the memory text.
   *
   * The text is the embedding surface and carries the evidence paths with the
   * statement, so it is no longer something a statement can be parsed back out
   * of. Optional because records written before that change have none, and a
   * claim that predates a field is not a claim to throw away.
   */
  statement: z.string().optional(),
  evidence: z.array(z.string()),
  /** Globs this claim governs. `*` means everywhere — see `Claim.isHouseRule`. */
  applies: z.array(z.string()).optional(),
  confidence: z.number().min(0).max(1),
  source: z.enum(SOURCES),
  commit: z.string().optional(),
  at: z.string(),
  /**
   * The last time someone read the code again and found the claim still
   * holds, and the commit they read. Kept apart from `commit` and `at`, which
   * say when it was written: a refresh moves this and leaves those alone.
   */
  verified: z.object({ commit: z.string(), at: z.string() }).optional(),
});

export const claimMetadataSchema = z.preprocess(fromNimbusMarker, claimMetadataObject);

export type ClaimInput = z.infer<typeof claimInputSchema>;
export type ClaimMetadata = z.infer<typeof claimMetadataSchema>;
