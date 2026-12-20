// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CoverageLedger } from '../coverage-ledger.js';
import type { Finding, Severity, Suppression, Verdict } from '../findings.js';
import type { StoredReview } from '../record/index.js';
import { ReconciledView } from './reconciled-view.js';
import type { RunFooter } from './footer-rows.js';
import { RunDetails } from './run-details.js';

/** The changed files the review opened, and the ones it did not. */
export interface CoverageFiles {
  opened: readonly string[];
  unopened: readonly string[];
  /** How much was read, without naming any file: `read 3 of 5 changed files`. */
  read: string;
}

/** Below this share of changed files read, a recommendation is qualified. */
const LOW_COVERAGE = 0.5;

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
    /** The review's id, which is how `weigh show` and `weigh answer` reach it again. */
    readonly id?: string,
    /** When the review was written, as an ISO time. */
    readonly at?: string,
    /** Which changed files were read. Absent when the view was not built from a record. */
    readonly files?: CoverageFiles,
    /** The run behind the review, in the panel's words. */
    readonly details?: RunDetails,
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
    const coverage = ReviewView._coverage(review, reconciled);
    return new ReviewView(
      review.summary,
      findings,
      review.verdict(),
      ReviewView._footer(review, coverage, reconciled),
      review.suppressed(),
      reconciled,
      review.id,
      review.at,
      { opened: review.coverage.opened, unopened: review.coverage.unopened, read: coverage.summary() },
      RunDetails.of(review),
    );
  }

  /** `1 high, 2 medium` — what the recommendation rests on — or what an empty review may claim. */
  counts(): string {
    if (this.numbered.length > 0) {
      return [...this.groups].map(([severity, findings]) => `${findings.length} ${severity}`).join(', ');
    }
    // "nothing to fix" is a claim about the code. A run that stopped early has
    // not earned it — all it can say is that it reported nothing.
    if (this.verdict.complete) return 'nothing to fix';
    return 'nothing reported';
  }

  /**
   * What qualifies the recommendation, one line each, in the order they are read.
   *
   * `coverage` is how the coverage reads in the note. A format that has to
   * write file paths its own way passes its own wording.
   */
  verdictNotes(coverage: string = this.footer.coverage): string[] {
    const { verdict, footer } = this;
    const notes: string[] = [];
    // Saying so is the point: a reader who disagrees needs to know the
    // recommendation was not the one the reviewer gave.
    if (verdict.raised) notes.push(`raised from "${verdict.reported}" — the findings below do not support it`);
    // Named from the level it came down from, not from what the model said:
    // a verdict can be lowered from `block` and still sit above a `reported`
    // of `approve`, and both lines are then true at once.
    if (verdict.loweredFrom) {
      notes.push(`lowered from "${verdict.loweredFrom}" — a second pass removed the findings it rested on`);
    }
    // A recommendation is only as good as what was read to reach it, and an
    // approval is where that matters most — it is the answer that ends the
    // conversation. The coverage line in the footer says the same thing, but
    // by then the reader has already taken the verdict at face value.
    if (footer.coverageRatio < LOW_COVERAGE) notes.push(`${coverage} — thin ground for a recommendation`);
    return notes;
  }

  /**
   * Said under the summary when a second pass removed findings.
   *
   * The summary was written by the first call, about findings the second one
   * has since taken away. It may argue for something no longer in the report,
   * and nothing else on the page says so.
   */
  summaryNote(): string | undefined {
    const dropped = this.footer.refuted?.dropped ?? 0;
    if (dropped === 0) return undefined;
    return `Written before a second pass removed ${dropped} finding${dropped === 1 ? '' : 's'}.`;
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
  private static _footer(
    review: StoredReview,
    coverage: CoverageLedger,
    reconciled: ReconciledView | undefined,
  ): RunFooter {
    const { repo, run, refuted } = review;
    const usage = run.usage ?? {};
    const suppressed = review.suppressed();
    const withheld = suppressed.filter((s) => s.ground === 'confidence').length;
    const heldBack = suppressed.filter((s) => s.ground === 'rereview').length;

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
