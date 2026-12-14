// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CorrectionSet } from '../corrections/index.js';
import { FindingSet, Suppression, type Finding } from '../findings.js';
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
 * a finding out — or `answered`, and only an `answered` a human's ruling stands
 * behind. Everything else is carried.
 */
export class OutcomeSet {
  private constructor(
    private readonly _outcomes: readonly Outcome[],
    private readonly _carried: readonly Finding[],
    private readonly _fresh: readonly Finding[],
    private readonly _continuation: Continuation,
    private readonly _answered: readonly Suppression[] = [],
  ) {}

  /**
   * Matches rulings to findings by fingerprint.
   *
   * `rulings` is undefined when the run produced no structured answer at all —
   * a continuation that stopped on its ceilings, or one whose output had to be
   * recovered from prose. That is not a failure needing its own path: no ruling
   * means unverified, which means carried, which is what the review would have
   * reported if it had never been a continuation.
   *
   * `corrections` is what an `answered` ruling is checked against. Left out,
   * nobody has ruled, so no finding can be answered.
   */
  static match(
    rulings: readonly ReportedOutcome[] | undefined,
    continuation: Continuation,
    reported: FindingSet,
    corrections: CorrectionSet = CorrectionSet.empty(),
  ): OutcomeSet {
    const byFingerprint = new Map((rulings ?? []).map((r) => [r.fingerprint, r]));
    const current = [...reported];
    const outcomes: Outcome[] = [];
    const carried: Finding[] = [];
    const answered: Suppression[] = [];
    const restated = new Set<string>();

    for (const finding of continuation.findings) {
      const ruling = byFingerprint.get(finding.id);

      if (!ruling) {
        outcomes.push(new Outcome(finding, 'unverified', 'this review did not rule on it'));
        carried.push(finding);
        continue;
      }

      if (continuation.isReReview && (ruling.status === 'fixed' || ruling.status === 'superseded')) {
        // A re-review reads a commit that has not changed, so nothing in it can
        // have fixed or moved a finding. The prompt says so; this is the same
        // rule after the call. Otherwise a model that reread the code could
        // remove a finding nobody ruled on by calling it fixed and citing a line.
        outcomes.push(
          new Outcome(finding, 'open', `called ${ruling.status} on a re-review, but the code has not changed — ${ruling.reason}`),
        );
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

      if (ruling.status === 'answered') {
        // Taken out only on a human's word. The model may say a ruling settles
        // a finding; it may not settle one nobody ruled on. The suppression
        // quotes the ruling rather than the model, because the ruling is what
        // the finding was taken out on.
        const ground = corrections.grounds(finding.id);
        if (ground) {
          outcomes.push(new Outcome(finding, 'answered', ruling.reason, undefined, ruling.evidence));
          answered.push(new Suppression(finding, 'answered', ground.oneLine()));
        } else {
          outcomes.push(
            new Outcome(finding, 'open', `called answered, but nobody ruled it intentional or incorrect — ${ruling.reason}`),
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
    return new OutcomeSet(outcomes, carried, fresh, continuation, answered);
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
    if (this._carried.length === 0 && this._answered.length === 0) return findings;
    // An answered finding the model reported again anyway stays out: the
    // ruling is about the finding, whichever copy of it arrives.
    const answered = new Set(this._answered.map((s) => s.finding.id));
    const kept = [...findings].filter((f) => !answered.has(f.id));
    // Deduped, in case the model restated a known finding anyway — ignoring an
    // instruction is not a reason to print the same thing twice.
    return new FindingSet([...kept, ...this._carried], [...findings.suppressed, ...this._answered]).deduped();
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
