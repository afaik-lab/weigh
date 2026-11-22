// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { FindingSet, type Finding } from '../findings.js';
import type { Continuation } from './continuation.js';
import { Outcome } from './outcome.js';
import { Reconciliation } from './reconciliation.js';
import type { ReportedOutcome } from './schema.js';

/**
 * What the model ruled, joined to the findings it was ruling on.
 *
 * Every path through here answers one question: when the review does not say a
 * finding is gone, who keeps it in front of the reader? The answer is always
 * this class, because the prompt has told the model not to restate a known
 * finding — so a finding the model does not resolve has to be put back, or it
 * disappears from the report *and* from the recommendation. A still-open
 * critical defect printing as `APPROVE · nothing to fix` is the worst thing
 * this tool could do, and it is one missing branch away.
 *
 * So the rule is: only `fixed`, and only a `fixed` that cites something, takes
 * a finding out. Everything else is carried.
 */
export class OutcomeSet {
  private constructor(
    private readonly _outcomes: readonly Outcome[],
    private readonly _carried: readonly Finding[],
    private readonly _fresh: readonly Finding[],
    private readonly _continuation: Continuation,
  ) {}

  /**
   * Matches rulings to findings by fingerprint.
   *
   * `rulings` is undefined when the run produced no structured answer at all —
   * a continuation that stopped on its ceilings, or one whose output had to be
   * recovered from prose. That is not a failure needing its own path: no ruling
   * means unverified, which means carried, which is what the review would have
   * reported if it had never been a continuation.
   */
  static match(
    rulings: readonly ReportedOutcome[] | undefined,
    continuation: Continuation,
    reported: FindingSet,
  ): OutcomeSet {
    const byFingerprint = new Map((rulings ?? []).map((r) => [r.fingerprint, r]));
    const current = [...reported];
    const outcomes: Outcome[] = [];
    const carried: Finding[] = [];
    const restated = new Set<string>();

    for (const finding of continuation.findings) {
      const ruling = byFingerprint.get(finding.id);

      if (!ruling) {
        outcomes.push(new Outcome(finding, 'unverified', 'this review did not rule on it'));
        carried.push(finding);
        continue;
      }

      if (ruling.status === 'fixed') {
        // Downgraded rather than refused. The review is still a good review;
        // what it cannot do is remove a finding without showing the code that
        // removed it.
        if (ruling.evidence.length === 0) {
          outcomes.push(
            new Outcome(finding, 'unverified', `called fixed with nothing cited — ${ruling.reason}`),
          );
          carried.push(finding);
        } else {
          outcomes.push(new Outcome(finding, 'fixed', ruling.reason, undefined, ruling.evidence));
        }
        continue;
      }

      if (ruling.status === 'superseded') {
        // Superseded by what? The model was told to report the restatement as a
        // finding; where it did not, the claim is simply still open, and
        // carrying it is the only way the reader sees it at all. A replacement
        // restates one finding: once claimed, a second ruling cannot point at
        // it too, or that second finding would leave with nothing restating it.
        const replacement = current.find(
          (f) =>
            f.path === finding.path &&
            f.category === finding.category &&
            f.id !== finding.id &&
            !restated.has(f.id),
        );
        if (replacement) {
          restated.add(replacement.id);
          outcomes.push(new Outcome(finding, 'superseded', ruling.reason, replacement, ruling.evidence));
        } else {
          outcomes.push(
            new Outcome(finding, 'open', `${ruling.reason} — but nothing in this review restates it`),
          );
          carried.push(finding);
        }
        continue;
      }

      // `open` and `unverified`: the finding stays in the report either way.
      // The difference is what the section says about it, not whether it is
      // shown — one is a claim that it is still there, the other an admission
      // that nobody checked.
      outcomes.push(new Outcome(finding, ruling.status, ruling.reason, undefined, ruling.evidence));
      carried.push(finding);
    }

    const known = new Set(continuation.findings.map((f) => f.id));
    const fresh = current.filter((f) => !known.has(f.id) && !restated.has(f.id));
    return new OutcomeSet(outcomes, carried, fresh, continuation);
  }

  /**
   * The findings a continuation reports: what it found, plus what it left open.
   *
   * Carried findings keep their own words and their own fingerprint, so a
   * reader sees the claim as it was first made and a correction recorded
   * against it still matches. They are not put through the confidence floor
   * again either: the floor is a bar on what this run is willing to assert, and
   * these are last run's assertions, already reported once.
   */
  applyTo(findings: FindingSet): FindingSet {
    if (this._carried.length === 0) return findings;
    // Deduped, in case the model restated a known finding anyway — ignoring an
    // instruction is not a reason to print the same thing twice.
    return new FindingSet([...findings, ...this._carried], findings.suppressed).deduped();
  }

  /**
   * The comparison, as the report and the stored record carry it.
   *
   * `since` is the commit this run's diff started from, when it was narrowed
   * to what changed after the last review.
   */
  reconciliation(since?: string): Reconciliation {
    return new Reconciliation(
      this._continuation.prior.id,
      this._continuation.prior.at,
      this._outcomes,
      this._fresh,
      since,
    );
  }
}
