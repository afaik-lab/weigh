// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { StoredReview } from '../record/index.js';

/** One fact about the run: its label, what it says, and whether it is code to be copied. */
export interface RunDetailRow {
  label: string;
  value: string;
  code: boolean;
}

/** What the record says about the run, before any of it is worded. */
interface RunFacts {
  id?: string;
  branch: string | null;
  base: string;
  headSha: string | null;
  mergeBase: string;
  uncommitted: boolean;
  model?: string;
  effort?: string;
  durationMs?: number;
  totalTokens?: number;
  cost?: number;
  stopped?: string;
}

/** As long as a short sha needs to be to stay unique in a large repository. */
const SHORT_SHA = 10;

/**
 * The run behind a review, as a list of labelled facts.
 *
 * Worded like the Weigh panel in Orca, so a reader moving between the panel
 * and a page sees the same labels. The terminal footer says more, in its own
 * words, through `FooterRows`: it is read at the moment the review ends, by
 * the person who ran it.
 */
export class RunDetails {
  private constructor(private readonly _facts: RunFacts) {}

  static of(review: StoredReview): RunDetails {
    const { repo, run } = review;
    return new RunDetails({
      id: review.id,
      branch: repo.branch,
      base: repo.base,
      headSha: repo.headSha,
      mergeBase: repo.mergeBase,
      uncommitted: repo.uncommitted,
      ...(run.model && { model: run.model }),
      ...(run.effort && { effort: run.effort }),
      ...(run.durationMs !== undefined && { durationMs: run.durationMs }),
      ...(run.usage?.totalTokens !== undefined && { totalTokens: run.usage.totalTokens }),
      ...(run.usage?.cost !== undefined && { cost: run.usage.cost }),
      ...(review.stopped && { stopped: review.stopped.detail }),
    });
  }

  /**
   * Every fact the record has, in the panel's order.
   *
   * A fact an older record lacks is left out rather than shown as zero: a
   * duration of "0 s" or a cost of "$0.00" would be read as true.
   */
  rows(): RunDetailRow[] {
    const f = this._facts;
    const rows: RunDetailRow[] = [];
    const add = (label: string, value: string | undefined, code = false) => {
      if (value) rows.push({ label, value, code });
    };
    add('Branch', f.branch ?? undefined, true);
    add('Base', f.base, true);
    add('Head', f.headSha?.slice(0, SHORT_SHA), true);
    add('Merge base', f.mergeBase.slice(0, SHORT_SHA), true);
    add('Uncommitted changes', f.uncommitted ? 'Yes' : 'No');
    add('Model', [f.model, f.effort].filter(Boolean).join(' · '));
    add('Duration', f.durationMs === undefined ? undefined : `${Math.round(f.durationMs / 1000)} s`);
    add('Tokens', f.totalTokens?.toLocaleString('en-US'));
    // Labelled, because the SDK prices every run at API rates, and on a
    // subscription login that is what the run would have cost rather than
    // what anyone paid.
    add('Cost', f.cost === undefined ? undefined : `$${f.cost.toFixed(2)} at API prices`);
    // Only when it did stop: what a review is worth depends first on whether it finished.
    add('Stopped', f.stopped);
    add('Review id', f.id, true);
    return rows;
  }
}
