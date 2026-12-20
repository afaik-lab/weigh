// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Finding, Severity } from '../findings.js';
import { Reconciliation, type ReconciledJson, type ReconciledStatus } from '../reconcile/index.js';

/** One finding from the last review, as a report prints what became of it. */
export interface ReconciledLine {
  status: ReconciledStatus;
  /** One line a human can check the status against. */
  reason: string;
  path: string;
  line: number;
  title: string;
  /** The prior finding's severity. Absent on an older record whose finding was not restated. */
  severity?: Severity;
  /** The number this report gave the finding that restated it, when one did. */
  pointer?: number;
}

/**
 * This review against the last one, read from a stored review.
 *
 * Plain lines rather than `Outcome`s. A stored outcome keeps where the prior
 * finding was and what it said, but not its anchor, so it cannot become a
 * `Finding` again — and printing it needs none of what a `Finding` adds.
 */
export class ReconciledView {
  private constructor(
    /** The id of the review this one was compared against. */
    readonly against: string,
    /** The commit that review was at, when this run was shown only what changed after it. */
    readonly since: string | undefined,
    /** How many rulings a re-review of the same commit was run for. */
    readonly rulings: number | undefined,
    /** In report order: what still stands first, then what was closed. */
    readonly lines: readonly ReconciledLine[],
    /** How many findings this run reported for the first time. */
    readonly fresh: number,
  ) {}

  /**
   * The stored comparison, numbered against this report's findings.
   *
   * The pointer comes from the same list the index numbers, so `→ #2` and `#2`
   * cannot disagree about which finding they mean. Outcomes are taken in the
   * order they were stored, which is already report order.
   */
  static of(json: ReconciledJson, findings: readonly Finding[]): ReconciledView {
    const lines = json.outcomes.map((outcome): ReconciledLine => {
      const at = outcome.restatedAs ? findings.findIndex((f) => f.id === outcome.restatedAs) : -1;
      const severity = outcome.severity ?? findings[at]?.severity;
      return {
        status: outcome.status,
        reason: outcome.reason,
        path: outcome.path,
        line: outcome.line,
        title: outcome.title,
        ...(severity && { severity }),
        ...(at >= 0 && { pointer: at + 1 }),
      };
    });
    return new ReconciledView(json.against, json.since, json.rulings, lines, json.new.length);
  }

  /** `1 still open · 2 fixed · 1 new`, said the way a live reconciliation says it. */
  describe(): string {
    return Reconciliation.summarise(
      this.lines.map((l) => l.status),
      this.fresh,
    );
  }

  /**
   * What to say when the last review reported nothing.
   *
   * A heading over an empty space reads as a bug, and the fact itself is worth
   * a line: a clean review before this one is context for whatever is above.
   */
  nothingBefore(): string {
    if (this.fresh) return 'The last review reported no findings, so every finding above is new.';
    return 'The last review reported no findings.';
  }

  /**
   * The footer's account of the review this one continued.
   *
   * A re-review is at the same commit, so "shown changes since" would name the
   * commit it was already at. What it was shown instead is the rulings.
   */
  continued(): string {
    if (this.rulings) return `${this.against} · re-reviewed for ${this.rulings} ruling(s) recorded since`;
    if (this.since) return `${this.against} · shown changes since ${this.since.slice(0, 8)}`;
    return this.against;
  }
}
