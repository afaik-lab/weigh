// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from 'zod';
import { CATEGORIES, SEVERITIES } from '../findings.js';

/**
 * What a human can say about a finding, and what each answer is allowed to do.
 *
 * The taxonomy is the whole slice. Four of these are a "no" and they do not
 * mean the same thing: two say the finding was never true, and two concede it
 * is true and decline to act on it now. Collapsing them is the single most
 * expensive mistake available here — a `wont-fix` accepted as grounds for
 * refutation teaches the reviewer to stop mentioning known defects, which is
 * the one failure in this design that nobody ever finds out about.
 *
 * Agreement is a label too. It changes no future review, and it is what the
 * eval set is made of: a finding a human called right is a labelled example,
 * and nothing else in this project produces one.
 */
export const CORRECTION_LABELS = ['incorrect', 'intentional', 'wont-fix', 'out-of-scope', 'confirmed'] as const;
export type CorrectionLabel = (typeof CORRECTION_LABELS)[number];

/** What one label is, said once, where every consumer reads it. */
export interface LabelRule {
  /** What the person is saying. Printed in refusals and in `nimbus corrections`. */
  means: string;
  /**
   * May a refuter kill a finding because this is on record?
   *
   * Two labels, and only two. The ruling has to be about the finding being
   * untrue — a misreading, or code that is deliberate — because a kill leaves
   * no trace in the next review.
   */
  grounds: boolean;
  /**
   * Does the finding stop being reported?
   *
   * Reporting only, and belief not at all: nimbus goes on holding that the
   * defect is real, which is what lets a `wont-fix` resurface when the
   * severity rises. That resurfacing is the consumer's business, not this
   * table's — what is recorded here is that the human declined, and when.
   */
  silences: boolean;
  /**
   * How far it carries.
   *
   * `repo` — the claim is about code, and the same misreading on another
   * branch is still a misreading. `branch` — the claim is about this change,
   * and carrying "not in this PR" to the next PR would silence a real finding
   * nobody declined.
   */
  reach: 'repo' | 'branch';
  /**
   * May it become a claim the reviewer is told up front?
   *
   * The two that dispute the finding, because what is promoted is the reason
   * rather than the ruling. Both labels were made to supply one: an
   * `intentional` states how the repository does things, and an `incorrect`
   * had to point at the code that shows the misreading. "You misread line 8"
   * generalises to nothing — but the sentence the person wrote under it is a
   * fact about the code, and that is what `Promotion` writes.
   *
   * The three that concede the finding is real teach nothing, and that is not
   * an omission. The defect is there; the review should go on finding it, and
   * only the report stays quiet.
   *
   * Whether, not what. The claim's kind and how far it is globbed are the
   * promoter's business — a convention is a rule of the house, a corrected
   * misreading is a fact about particular files.
   */
  teaches: boolean;
  /**
   * What the person has to supply, beyond the label.
   *
   * Cite-or-die, and the burden follows the power. A correction that can kill
   * a finding carries what the finding carried: a reason, and for a misreading
   * the code that shows it — "you misread this" is answerable only by pointing
   * at what it says. The three that concede the finding is real justify
   * nothing, because they take nothing away from a later review.
   */
  needs: 'a reason and a citation' | 'a reason' | 'nothing';
}

export const LABEL_RULES: Record<CorrectionLabel, LabelRule> = {
  incorrect: {
    means: 'the review misread the code',
    grounds: true,
    silences: false,
    reach: 'repo',
    teaches: true,
    needs: 'a reason and a citation',
  },
  intentional: {
    means: 'the code is deliberate; this is how the repository does it',
    grounds: true,
    silences: false,
    reach: 'repo',
    teaches: true,
    needs: 'a reason',
  },
  'wont-fix': {
    means: 'a real defect, deprioritised',
    grounds: false,
    silences: true,
    reach: 'branch',
    teaches: false,
    needs: 'nothing',
  },
  'out-of-scope': {
    means: 'real, but not this change',
    grounds: false,
    silences: true,
    reach: 'branch',
    teaches: false,
    needs: 'nothing',
  },
  confirmed: {
    means: 'the finding is right',
    grounds: false,
    silences: false,
    reach: 'branch',
    teaches: false,
    needs: 'nothing',
  },
};

/** The record's version, so a reader refuses what it cannot read. */
export const CORRECTION_VERSION = 1;

/**
 * Enough of the finding to read the ledger without opening the review.
 *
 * A copy, deliberately. The fingerprint is the join key and the review is
 * named beside it, so nothing here is load-bearing — but a list of corrections
 * that said only `6c349617bd72d368 · intentional` would be unreadable, and a
 * record a human cannot check is a record a human cannot correct.
 */
const correctedFindingSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive(),
  title: z.string().min(1),
  severity: z.enum(SEVERITIES),
  category: z.enum(CATEGORIES),
});

export const correctionSchema = z.object({
  version: z.literal(CORRECTION_VERSION),
  /** When it was said. Two rulings on one finding are resolved by this. */
  at: z.string().min(1),
  /** Who said it. A suppression nobody signed is not auditable. */
  by: z.string().min(1),
  label: z.enum(CORRECTION_LABELS),
  /** `Finding.id` — the content anchor, which is why this survives a rebase. */
  fingerprint: z.string().min(1),
  reason: z.string().nullable(),
  /** `path` or `path:line`, as the claim contract writes evidence. */
  citations: z.array(z.string().min(1)),
  /** The review that printed the number this was typed against. */
  review: z.string().min(1),
  repo: z.object({
    target: z.string().min(1),
    branch: z.string().nullable(),
  }),
  finding: correctedFindingSchema,
});

export type CorrectionJson = z.infer<typeof correctionSchema>;
