import { z } from 'zod';

/**
 * The contract between everything that writes repository knowledge.
 *
 * Three actors produce it — a priming agent that explores a repository before
 * any review, retrieval during a review, and nimbus writing back what it
 * learned — so the shape is the thing that has to be specified. Two writers
 * diverge the first time either side changes a field, which is also why none of
 * them talks to the store directly: they all go through `nimbus context`.
 */

/** What kind of claim this is. */
export const KINDS = ['architecture', 'convention', 'invariant', 'hotspot', 'glossary'] as const;
export type Kind = (typeof KINDS)[number];

/** Who produced a claim. */
export const SOURCES = ['priming', 'review'] as const;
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
  confidence: z.number().min(0).max(1).optional(),
  provenance: z
    .object({
      source: z.enum(SOURCES).optional(),
      commit: z.string().optional(),
      at: z.string().optional(),
    })
    .optional(),
});

/** What is stored beside the statement, and read back out of it. */
export const claimMetadataSchema = z.object({
  nimbus: z.literal('claim'),
  kind: z.enum(KINDS),
  evidence: z.array(z.string()),
  confidence: z.number().min(0).max(1),
  source: z.enum(SOURCES),
  commit: z.string().optional(),
  at: z.string(),
});

export type ClaimInput = z.infer<typeof claimInputSchema>;
export type ClaimMetadata = z.infer<typeof claimMetadataSchema>;
