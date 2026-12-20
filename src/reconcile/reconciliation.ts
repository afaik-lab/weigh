// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { FindingSet, type Finding } from '../findings.js';
import type { Outcome } from './outcome.js';
import { RECONCILED, type ReconciledJson, type ReconciledStatus } from './schema.js';

/** The order the statuses are reported in: what still stands, before what does not. */
const ORDER: readonly ReconciledStatus[] = ['open', 'superseded', 'unverified', 'answered', 'fixed'];

/** How a status reads on the page. `open` is a sentence, not a state name. */
const LABELS: Record<ReconciledStatus, string> = {
  open: 'still open',
  superseded: 'superseded',
  unverified: 'unverified',
  fixed: 'fixed',
  answered: 'answered',
};

/** One review set against the one before it. */
export class Reconciliation {
  constructor(
    /** The id of the review this was compared against. */
    readonly against: string,
    /** When that review was, ISO 8601. */
    readonly at: string,
    private readonly _outcomes: readonly Outcome[],
    private readonly _fresh: readonly Finding[],
    /** The commit that review was at, when this run was shown only what changed after it. */
    readonly since?: string,
  ) {}

  /** What became of each finding the last review reported. */
  get outcomes(): readonly Outcome[] {
    return this._outcomes;
  }

  /**
   * Findings reported for the first time this run.
   *
   * A restatement is not new. It carries a new fingerprint, because the code it
   * names has changed, but the problem is one the last review already made —
   * and counting it twice would say this run found something it did not.
   */
  get fresh(): readonly Finding[] {
    return this._fresh;
  }

  /**
   * The findings in `findings` that this run reported for the first time.
   *
   * Matched by fingerprint against `fresh`, so a finding a human's ruling has
   * since taken out of the set stays out. What the last review found, carried
   * or restated, is not here: those were judged when they were first reported,
   * and a second opinion on a continuation is a second opinion on what is new.
   */
  newIn(findings: FindingSet): FindingSet {
    const fresh = new Set(this._fresh.map((f) => f.id));
    return new FindingSet([...findings].filter((f) => fresh.has(f.id)));
  }

  /** Nothing carried over and nothing new: there is no comparison to print. */
  get isEmpty(): boolean {
    return this._outcomes.length === 0 && this._fresh.length === 0;
  }

  count(status: ReconciledStatus): number {
    return this._outcomes.filter((o) => o.status === status).length;
  }

  /** Outcomes in report order: what still stands first, then what was closed. */
  ordered(): Outcome[] {
    return [...this._outcomes].sort(
      (a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.finding.compare(b.finding),
    );
  }

  /** How `status` reads on the page. */
  static label(status: ReconciledStatus): string {
    return LABELS[status];
  }

  /** The widest label, so a column of them lines up. */
  static get labelWidth(): number {
    return Math.max(...Object.values(LABELS).map((l) => l.length));
  }

  /** `1 still open · 2 fixed · 1 new`, leaving out whatever is zero. */
  describe(): string {
    return Reconciliation.summarise(
      this._outcomes.map((o) => o.status),
      this._fresh.length,
    );
  }

  /**
   * The same line, from the statuses alone.
   *
   * Static so a reconciliation read back from a record says it the same way,
   * without the findings a live one holds.
   */
  static summarise(statuses: readonly ReconciledStatus[], fresh: number): string {
    const count = (status: ReconciledStatus) => statuses.filter((s) => s === status).length;
    const parts = RECONCILED.filter((s) => count(s) > 0).map((s) => `${count(s)} ${Reconciliation.label(s)}`);
    if (fresh) parts.push(`${fresh} new`);
    return parts.join(' · ');
  }

  toJSON(): ReconciledJson {
    return {
      against: this.against,
      at: this.at,
      ...(this.since && { since: this.since }),
      outcomes: this.ordered().map((o) => o.toJSON()),
      new: this._fresh.map((f) => f.id),
    };
  }
}
