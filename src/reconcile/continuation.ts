import type { ReviewContext } from '../context.js';
import type { Finding } from '../findings.js';
import type { StoredReview } from '../record/index.js';

/**
 * This review, continuing the last one.
 *
 * A second review of a branch is not a fresh review and should not be run as
 * one. It sees the same full diff — coverage is not inherited, and a defect in
 * a file nobody touched this time is still a defect — but it is also handed the
 * findings the last review left standing, told to rule on them rather than
 * restate them, and held to a schema with a place for both.
 *
 * Whether a run is a continuation is a fact about the stored record, decided
 * before the call. Nothing about it is inferred from what comes back.
 */
export class Continuation {
  private constructor(
    /** The review this one continues. */
    readonly prior: StoredReview,
    private readonly _findings: readonly Finding[],
  ) {}

  /**
   * The continuation this run is, or nothing — in which case it is a fresh
   * review, which is always the safe answer.
   *
   * Every condition below is a way for the prior findings to be about a
   * different question than the one this run is asking. A review of another
   * branch is a different change. A run that stopped on its ceilings never
   * finished forming the list. A base or merge base that has moved means the
   * comparison itself has changed, so "gone" could mean "no longer in the
   * diff" rather than "fixed". And a review of the working tree has no commit
   * to have been a baseline.
   */
  static from(prior: StoredReview | undefined, context: ReviewContext): Continuation | undefined {
    if (!prior) return undefined;
    const { repo } = context;
    // A detached HEAD has no branch to match on, so there is nothing that makes
    // one review the predecessor of another.
    if (!repo.branch || prior.repo.branch !== repo.branch) return undefined;
    if (prior.stopped) return undefined;
    if (prior.repo.uncommitted) return undefined;
    if (prior.repo.base !== repo.base || prior.repo.mergeBase !== repo.mergeBase) return undefined;

    // Nothing to rule on. A review whose predecessor found nothing is a fresh
    // review in every way that matters, and saying so keeps the prompt simple.
    const findings = prior.findings();
    return findings.length === 0 ? undefined : new Continuation(prior, findings);
  }

  /** The findings this review has to rule on. */
  get findings(): readonly Finding[] {
    return this._findings;
  }

  /**
   * The part of the reviewer's instructions that only applies when continuing.
   *
   * Appended to the standing instructions rather than replacing them: this
   * review does everything the fresh one does, and then one thing more. Two
   * sets of instructions that were "mostly the same" would drift in prose the
   * way two implementations drift in code, and these are the most heavily tuned
   * words in the project.
   */
  instructions(): string {
    return [
      '',
      'This branch has been reviewed before.',
      '',
      'The findings from that review are listed after the change, each under its fingerprint. They',
      'are already known. Do not report them again as findings — rule on them instead, one entry',
      'per fingerprint, in `outcomes`.',
      '',
      'Rule by reading the code as it stands now:',
      '- open: the defect is still there, as described. Nothing to add.',
      '- superseded: still there, but the code it pointed at has changed enough that the old',
      '  description no longer locates it. Rule it superseded *and* report it as a new finding.',
      '- fixed: this change removed it. Cite the lines that did. A fix you cannot point at is a',
      '  finding you deleted, and it will be read as unverified instead.',
      '- unverified: you could not tell. Say why. This is the honest answer when nothing in the',
      '  change touches the code the finding was about and you have no way to check it.',
      '',
      'A finding you leave open is still shown to the reader and still counts towards the',
      'recommendation, so there is no need to restate it and no risk in leaving it standing. Rule on',
      'every fingerprint: one you leave out is treated as unverified, which is safe and less useful',
      'than the answer you could have given.',
      '',
      'Review the rest of the change exactly as you would otherwise, and report anything new.',
    ].join('\n');
  }

  /**
   * The findings as this review receives them, appended to the change.
   *
   * The suggestion is included, which the refute pass deliberately withholds.
   * The two are asking different questions: a refuter is deciding whether to
   * believe a claim, and the suggested patch is that claim at its most
   * persuasive — while this review is deciding whether the change answered it,
   * and the fix that was proposed is part of what the change may have done.
   */
  render(): string {
    const out = [
      '# Findings from the last review',
      '',
      `Reported on ${this.prior.at} against the same base. ${this._findings.length} finding${
        this._findings.length === 1 ? '' : 's'
      }, most serious first.`,
      'Rule on each one in `outcomes`, keyed by the fingerprint above it.',
    ];
    for (const finding of this._findings) out.push('', ...this._describe(finding));
    return out.join('\n');
  }

  /**
   * One finding, with the fingerprint as its heading.
   *
   * On a line of its own because it is the one part of this the model has to
   * reproduce character for character. Buried in a sentence it gets
   * paraphrased, and a ruling nobody can match to a finding does nothing.
   */
  private _describe(finding: Finding): string[] {
    const out = [
      `## ${finding.id}`,
      `${finding.severity} · ${finding.category} · confidence ${finding.confidence.toFixed(2)}`,
      `${finding.path}:${finding.line}`,
      '',
      finding.title,
      finding.body,
    ];

    if (finding.evidence.length) {
      out.push('', 'Evidence it cited:');
      for (const cited of finding.evidence) out.push(`  ${cited.path}:${cited.line}  ${cited.snippet}`);
    }
    if (finding.suggestion) out.push('', `Fix it proposed: ${finding.suggestion}`);
    return out;
  }
}
