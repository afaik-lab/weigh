// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CoverageLedger } from '../coverage-ledger.js';
import type { Finding, Severity, Suppression, Verdict } from '../findings.js';
import type { StoredReview } from '../record/index.js';
import { ReconciledView } from './reconciled-view.js';
import type { RunFooter } from './review-renderer.js';

/**
 * What every format shows of one review, read from its record.
 *
 * The record is the review; this is the one place that turns it into the facts
 * a reader is shown. Text, markdown and the PR comment each lay these out their
 * own way, but none of them works out a number, a count or a footer line for
 * itself — so `#3` is the same finding in all of them.
 */
export class ReviewView {
  /** Each finding with the number the report gives it, counting from 1. */
  readonly numbered: ReadonlyArray<[number, Finding]>;
  /** The same findings by severity, most severe first. */
  readonly groups: ReadonlyMap<Severity, Finding[]>;

  constructor(
    readonly summary: string,
    /** In report order, which is the order the record stored them in. */
    findings: readonly Finding[],
    readonly verdict: Verdict,
    readonly footer: RunFooter,
    /** What was taken out, and by whose hand. */
    readonly suppressed: readonly Suppression[] = [],
    /** This review against the last one, when there was a last one. */
    readonly reconciled?: ReconciledView,
  ) {
    this.numbered = findings.map((finding, i) => [i + 1, finding]);
    const groups = new Map<Severity, Finding[]>();
    for (const finding of findings) {
      const group = groups.get(finding.severity);
      if (group) group.push(finding);
      else groups.set(finding.severity, [finding]);
    }
    this.groups = groups;
  }

  static of(review: StoredReview): ReviewView {
    const findings = review.findings();
    const reconciled = review.reconciled && ReconciledView.of(review.reconciled, findings);
    return new ReviewView(
      review.summary,
      findings,
      review.verdict(),
      ReviewView._footer(review, reconciled),
      review.suppressed(),
      reconciled,
    );
  }

  /** The number this report gave `finding`. */
  numberOf(finding: Finding): number {
    return this.numbered.find(([, f]) => f === finding)![0];
  }

  /**
   * The facts under the report, from the record alone.
   *
   * Anything an older record lacks is left out rather than guessed. A footer
   * that says less is still true; one that fills a gap with a default is not.
   */
  private static _footer(review: StoredReview, reconciled: ReconciledView | undefined): RunFooter {
    const { repo, run, refuted } = review;
    const usage = run.usage ?? {};
    const suppressed = review.suppressed();
    const withheld = suppressed.filter((s) => s.ground === 'confidence').length;
    const heldBack = suppressed.filter((s) => s.ground === 'rereview').length;
    const coverage = ReviewView._coverage(review, reconciled);

    return {
      coverage: coverage.describe(),
      coverageRatio: review.coverage.ratio,
      model: run.model ?? 'model not recorded',
      ...(run.effort && { effort: run.effort }),
      ...(run.channel && { channel: run.channel }),
      ...(review.stopped && { stopped: review.stopped.detail }),
      ...(run.nudges !== undefined && { nudges: run.nudges }),
      ...(withheld > 0 && {
        withheld: { count: withheld, ...(run.confidenceFloor !== undefined && { floor: run.confidenceFloor }) },
      }),
      ...(heldBack > 0 && {
        heldBack: {
          count: heldBack,
          ...(run.rereviewConfidenceFloor !== undefined && { floor: run.rereviewConfidenceFloor }),
        },
      }),
      ...(refuted && {
        refuted: {
          dropped: refuted.dropped ?? 0,
          kept: refuted.kept ?? 0,
          ...(refuted.carried && { carried: refuted.carried }),
          ...(refuted.stopped && { stopped: refuted.stopped.detail }),
        },
      }),
      modelCalls: usage.modelCalls ?? 0,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      cachedTokens: usage.cachedTokens ?? 0,
      ...(usage.cost !== undefined && { cost: usage.cost }),
      durationMs: run.durationMs ?? 0,
      base: repo.base,
      baseSha: repo.baseSha,
      head: ReviewView._head(review),
      ...(run.recalled && { recalled: run.recalled }),
      ...(reconciled && { continued: reconciled.continued() }),
      ...(review.file && { saved: review.file }),
    };
  }

  /**
   * The coverage the run counted, rebuilt so it reads as the run said it.
   *
   * An older record does not say whether it counted only the files since the
   * last review. A comparison narrowed to a commit is the case where it did.
   */
  private static _coverage(review: StoredReview, reconciled: ReconciledView | undefined): CoverageLedger {
    const { opened, unopened, sinceLastReview } = review.coverage;
    const ledger = new CoverageLedger([...opened, ...unopened], sinceLastReview ?? Boolean(reconciled?.since));
    for (const path of opened) ledger.record(path);
    return ledger;
  }

  private static _head(review: StoredReview): string {
    if (review.repo.uncommitted) return 'working tree';
    return review.repo.headSha?.slice(0, 8) ?? '—';
  }
}
