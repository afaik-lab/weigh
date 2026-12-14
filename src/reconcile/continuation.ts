// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ReviewContext } from '../context.js';
import type { Correction } from '../corrections/index.js';
import type { Finding } from '../findings.js';
import type { StoredReview } from '../record/index.js';

/** Whether `ancestor` is `descendant` or comes before it, in the repository under review. */
export type IsAncestor = (ancestor: string, descendant: string) => boolean;

/** What can be said without the repository: a commit comes after itself and nothing else. */
const SAME_COMMIT: IsAncestor = (ancestor, descendant) => ancestor === descendant;

/**
 * This review, continuing the last one.
 *
 * A second review of a branch is not a fresh review and should not be run as
 * one. It is shown what changed since the last review rather than the whole
 * branch, handed the findings that review left standing, told to rule on them
 * rather than restate them, and held to a schema with a place for both.
 *
 * Every finding is handed over, including those in files nothing has touched
 * since. A fix can land somewhere other than the line a finding named — a
 * caller that now validates its input — and only the model reading the change
 * can see that. What it is told is which findings the change could plausibly
 * have reached, so the rest cost it a ruling and not a re-read.
 *
 * Whether a run is a continuation is a fact about the stored record, decided
 * before the call. Nothing about it is inferred from what comes back.
 */
export class Continuation {
  private constructor(
    /** The review this one continues. */
    readonly prior: StoredReview,
    private readonly _findings: readonly Finding[],
    private readonly _rulings: readonly Correction[] = [],
  ) {}

  /**
   * The continuation this run is, or nothing — in which case it is a fresh
   * review, which is always the safe answer.
   *
   * `isAncestor` answers for the repository under review. Left out, only an
   * unmoved merge base is accepted.
   */
  static from(
    prior: StoredReview | undefined,
    context: ReviewContext,
    isAncestor: IsAncestor = SAME_COMMIT,
  ): Continuation | undefined {
    if (!prior || Continuation.refusal(prior, context, isAncestor)) return undefined;
    // A review that found nothing is still a baseline. It says which commit
    // was read, and that is what lets this run be shown only what came after
    // — or stop, when nothing did. Treated as no review at all, a clean
    // result sent every later run back over the whole branch.
    return new Continuation(prior, prior.findings());
  }

  /**
   * Why `prior` cannot be the review this run continues, or nothing when it can.
   *
   * Every reason is a way for the prior findings to be about a different
   * question than the one this run is asking. A review of another branch is a
   * different change. A run that stopped on its ceilings never finished
   * forming the list. A review of the working tree has no commit to have been
   * a baseline. And a merge base that went anywhere but forward — another
   * base, or an older point on it — changes the comparison itself, so code
   * the last review read may now count as the base's and not the branch's.
   *
   * A merge base that moved forward does not. That is the base merged into
   * the branch, the branch rebased onto it, or the branch it was stacked on
   * merged and the branch retargeted. The change is still the one that was
   * reviewed, and the diff since leaves out what the base brought in. The
   * base's name is not compared: a branch retargeted from the one it was
   * stacked on to where that one merged is the case this exists for.
   *
   * Phrased to follow "the last review", because a run that refuses every
   * earlier review says why, and a fresh review nobody asked for that does not
   * say why reads as a bug.
   */
  static refusal(prior: StoredReview, context: ReviewContext, isAncestor: IsAncestor = SAME_COMMIT): string | undefined {
    const { repo } = context;
    // A detached HEAD has no branch to match on, so there is nothing that makes
    // one review the predecessor of another.
    if (!repo.branch || prior.repo.branch !== repo.branch) return 'was of another branch';
    if (prior.stopped) return `stopped early on ${prior.stopped.reason}, so it never finished its findings`;
    if (prior.repo.uncommitted) return 'was of the working tree, so it names no commit to continue from';
    if (prior.repo.mergeBase !== repo.mergeBase && !isAncestor(prior.repo.mergeBase, repo.mergeBase)) {
      return (
        `was against ${prior.repo.base} at merge base ${prior.repo.mergeBase.slice(0, 8)}, ` +
        `and this run's merge base ${repo.mergeBase.slice(0, 8)} on ${repo.base} does not come after it`
      );
    }
    return undefined;
  }

  /**
   * The continuation of the newest review that can be one, or nothing.
   *
   * Walks back past the reviews `from` refuses instead of stopping at the
   * first. Taking only the newest, one `--uncommitted` run made the next
   * review start from scratch, and when that one stopped on its cost ceiling
   * the next did too — each refusal sending every later run over the whole
   * branch, while a complete review of an earlier commit sat one slot older.
   * The refused ones are no baseline, but they do not make an older one wrong:
   * it still names a commit that was read in full, against the same base.
   */
  static latest(
    priors: Iterable<StoredReview>,
    context: ReviewContext,
    isAncestor: IsAncestor = SAME_COMMIT,
  ): Continuation | undefined {
    for (const prior of priors) {
      const continuation = Continuation.from(prior, context, isAncestor);
      if (continuation) return continuation;
    }
    return undefined;
  }

  /**
   * This continuation, run again on the commit it already read because people
   * have ruled on its findings since.
   *
   * A different job from a continuation over new commits. The code is the
   * same, so there is no fix to confirm and no regression to catch. What
   * changed is what was said about the findings, and the review is there to
   * weigh that, not to read the branch again.
   */
  reReviewing(rulings: readonly Correction[]): Continuation {
    return new Continuation(this.prior, this._findings, rulings);
  }

  /**
   * The rulings in `rulings` a re-review could act on: an `intentional` or
   * `incorrect` on one of these findings.
   *
   * Those are the only ones that need the model. A `wont-fix` or an
   * `out-of-scope` needs no judgement: it takes effect, with no call of its
   * own, at the next review that runs (see `silenced`). A `confirmed` changes
   * no later review. A ruling on a finding this review did not report, from another
   * branch say, cannot be what answers one of these: `answered` is only
   * accepted on a finding someone ruled on. Paying for a re-review on any of
   * them buys nothing, and risks the small findings a re-read turns up.
   */
  answerable(rulings: readonly Correction[]): Correction[] {
    const known = new Set(this._findings.map((f) => f.id));
    return rulings.filter((ruling) => ruling.grounds && known.has(ruling.fingerprint));
  }

  /**
   * The rulings in `rulings` that silence one of these findings: a `wont-fix`
   * or an `out-of-scope`.
   *
   * Not a reason to re-review. They are counted so a run that stops can say
   * the findings it lists as standing are not all going to be reported again.
   */
  silenced(rulings: readonly Correction[]): Correction[] {
    const known = new Set(this._findings.map((f) => f.id));
    return rulings.filter((ruling) => ruling.silences && known.has(ruling.fingerprint));
  }

  /** The findings this review has to rule on. */
  get findings(): readonly Finding[] {
    return this._findings;
  }

  /** The rulings recorded since the last review, when this run re-reviews its commit. */
  get rulings(): readonly Correction[] {
    return this._rulings;
  }

  /** Whether this run re-reviews the last review's commit for rulings made since. */
  get isReReview(): boolean {
    return this._rulings.length > 0;
  }

  /**
   * Whether there is anything to rule on.
   *
   * Without, the review is asked for no rulings and returns the ordinary
   * schema: a place for answers to questions nobody asked is a place for the
   * model to invent some.
   */
  get rulesOn(): boolean {
    return this._findings.length > 0;
  }

  /**
   * The part of the reviewer's instructions that only applies when continuing.
   *
   * Appended to the standing instructions rather than replacing them. Two
   * sets of instructions that were "mostly the same" would drift in prose the
   * way two implementations drift in code, and these are the most heavily tuned
   * words in the project.
   *
   * Shown only what changed since the last review, it is asked for less than
   * the standing instructions describe: what became of the old findings, and
   * regressions. Asked to review as usual, a continuation re-reviewed the
   * branch through the narrow diff, and each run reported a fresh crop of
   * findings in code the last review had already read — which is noise about
   * the branch, not news about the fixes. Shown the whole branch, as it is when
   * the last reviewed commit is gone, it cannot tell new code from old, so it
   * reviews as usual.
   */
  instructions(context: ReviewContext): string {
    if (this.isReReview) return this._reReviewInstructions();
    const narrowed = Boolean(context.since);
    // Nothing to rule on. Shown the whole branch, this is a fresh review and
    // the standing instructions are all of it; shown only what changed, it is
    // a hunt for regressions and nothing else.
    if (!this.rulesOn) {
      if (!narrowed) return '';
      return [
        '',
        'This branch has been reviewed before, and that review reported no findings.',
        ...this._narrowJob(),
        '',
        ...this._regressionsOnly(),
      ].join('\n');
    }
    return [
      '',
      'This branch has been reviewed before.',
      ...(narrowed ? this._narrowJob() : []),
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
      ...(narrowed
        ? ['- unverified: you could not tell. Say why.', ...this._scopeNote()]
        : [
            '- unverified: you could not tell. Say why. This is the honest answer when nothing in the',
            '  change touches the code the finding was about and you have no way to check it.',
          ]),
      '',
      'A finding you leave open is still shown to the reader and still counts towards the',
      'recommendation, so there is no need to restate it and no risk in leaving it standing. Rule on',
      'every fingerprint: one you leave out is treated as unverified, which is safe and less useful',
      'than the answer you could have given.',
      '',
      ...(narrowed
        ? this._regressionsOnly()
        : ['Review the rest of the change exactly as you would otherwise, and report anything new.']),
    ].join('\n');
  }

  /**
   * The instructions for a re-review of the same commit.
   *
   * Most of the words are about what not to do. Handed code it has already
   * read and told to review it, a model finds a fresh batch of small things
   * every time, and the loop of ruling and re-reviewing never settles. So it
   * is told that new findings are not expected, and the few it may report are
   * held to a higher bar after the call as well as before it.
   *
   * It is also told which findings will not be reported, because it is shown
   * the rulings that take them out. A `wont-fix` finding is still there, so
   * its outcome is `open`, but `CorrectionSet.applyTo` suppresses it after the
   * call. Told only that it is open, a re-review wrote "it stays open" into a
   * summary printed above a report that did not list it.
   */
  private _reReviewInstructions(): string {
    return [
      '',
      'This branch has been reviewed before, at this same commit. The code has not changed since.',
      'What is new is what people said about that review’s findings. Their rulings are listed after',
      'the findings. What they taught about this repository is part of what Weigh knows, above.',
      '',
      'This review has a narrower job than the one described above. It is not a second look at the',
      'branch: the whole of it was read last time. Your job is to rule on the findings from that',
      'review in the light of what was said.',
      '',
      'The findings are listed after the change, each under its fingerprint. Do not report them again',
      'as findings — rule on them instead, one entry per fingerprint, in `outcomes`:',
      '- open: the defect is still there, as described. A ruling that agrees with it or puts it off',
      '  does not change that. But a finding someone ruled wont-fix or out-of-scope is not reported',
      '  again: rule it open, and leave it out of the summary and the recommendation.',
      '- answered: someone ruled it intentional or incorrect, and the reason holds up against the',
      '  code. Quote the ruling or the fact you rely on in the reason, and cite the code it is about.',
      '  Only a finding someone ruled intentional or incorrect can be answered; any other stays open.',
      '- unverified: you could not tell. Say why.',
      'Do not rule a finding fixed or superseded. Nothing in the code has changed.',
      '',
      'A finding you leave open is still shown to the reader and still counts towards the',
      'recommendation. Rule on every fingerprint: one you leave out is treated as unverified.',
      '',
      'New findings are not expected. Report one only if it really matters: a medium or worse',
      'defect you are confident of, that the last review missed. Do not report low or nit findings.',
      'An empty list of new findings is the expected outcome. Do not look for something to report.',
      '',
      'The summary and the recommendation are still about the branch as a whole: weigh the findings',
      'you leave open alongside anything new. Do not describe a finding you answered, or one ruled',
      'wont-fix or out-of-scope, as still standing: none of them is reported.',
    ].join('\n');
  }

  /**
   * What this review is for, said before anything it is asked to do.
   *
   * First because it overrides the standing instructions above it, which
   * describe a review that looks for every defect a colleague would catch.
   */
  private _narrowJob(): string[] {
    if (!this.rulesOn) {
      return [
        '',
        'This review has a narrower job than the one described above. It is not a second look at the',
        'branch: the rest of it was reviewed last time. Your job is to catch regressions — defects',
        'that the changes since the last review introduced.',
      ];
    }
    return [
      '',
      'This review has a narrower job than the one described above. It is not a second look at the',
      'branch: the rest of it was reviewed last time, and what that review found is listed below.',
      'Your job is to rule on those findings, and to catch regressions — defects that the changes',
      'since the last review introduced.',
    ];
  }

  /**
   * The bar a new finding has to clear.
   *
   * A regression is tied to a changed line, because that is the one thing
   * that tells it apart from a first-review finding arriving late. A broken
   * caller still qualifies: the line it now breaks on is the one it cites.
   */
  private _regressionsOnly(): string[] {
    return [
      'Report a new finding only when it is a regression:',
      '- It must be caused by a line these changes added or altered, and cite that line as',
      '  evidence. Code elsewhere that these changes now break counts, citing the change.',
      '- Do not report problems in code these changes did not touch, even ones you notice while',
      '  checking a ruling. The last review read that code, and a new finding there is not news',
      '  about these changes.',
      ...(this.rulesOn ? ['- Restating a superseded finding is not a new finding, and is not held to this.'] : []),
      '',
      'An empty list of new findings is the expected outcome when the fixes are sound. Do not',
      'look for something to report.',
      '',
      ...(this.rulesOn
        ? [
            'The summary and the recommendation are still about the branch as a whole: weigh the',
            'findings you leave open alongside anything new.',
          ]
        : ['The summary and the recommendation are still about the branch as a whole.']),
    ];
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
  render(context: ReviewContext): string {
    // Nothing to hand over. An empty heading would read as findings lost.
    if (!this.rulesOn) return '';
    // A re-review has no changes to mark against: every finding would read
    // "not touched", which says nothing the instructions did not.
    const changed = context.since && !this.isReReview ? this._changed(context) : undefined;
    const out = [
      '# Findings from the last review',
      '',
      `Reported on ${this.prior.at} against ${this._baseThen(context)}. ${this._findings.length} finding${
        this._findings.length === 1 ? '' : 's'
      }, most serious first.`,
    ];
    if (changed) {
      const touched = this._findings.filter((f) => this._touches(f, changed)).length;
      out.push(`${touched} of them ${touched === 1 ? 'is' : 'are'} in files the changes since then touched.`);
    }
    out.push('Rule on each one in `outcomes`, keyed by the fingerprint above it.');
    for (const finding of this._findings) out.push('', ...this._describe(finding, changed));
    if (this.isReReview) out.push('', ...this._renderRulings());
    return out.join('\n');
  }

  /**
   * The rulings made since the last review, as people recorded them.
   *
   * Each one says the finding it is about by fingerprint, so the model can
   * join a ruling to the finding above without guessing. A ruling on a
   * finding from another review is listed too: the reason may bear on one of
   * these.
   */
  private _renderRulings(): string[] {
    const out = [
      '# Rulings since the last review',
      '',
      `${this._rulings.length} ruling${this._rulings.length === 1 ? '' : 's'}, oldest first.`,
    ];
    for (const ruling of this._rulings) out.push('', ruling.describe());
    return out;
  }

  /** The base the last review was against, in words that say whether it has moved since. */
  private _baseThen(context: ReviewContext): string {
    const then = this.prior.repo;
    if (then.mergeBase === context.repo.mergeBase) return 'the same base';
    return `${then.base} at merge base ${then.mergeBase.slice(0, 8)}, which the base has moved on from since`;
  }

  /**
   * How to rule on a finding the change did not reach.
   *
   * Said once here and marked on each finding below, rather than left for the
   * model to work out from the file list. Unmarked, it either re-reads every
   * untouched file to confirm nothing moved — the cost this mode exists to cut
   * — or calls them unverified, which tells the reader nothing they did not
   * already know.
   */
  private _scopeNote(): string[] {
    return [
      '',
      'Each finding is marked as touched by the changes since the last review, or not. A finding',
      'nothing has touched is still there unless something in these changes fixed it from',
      'elsewhere — a caller that now checks its input, a guard added upstream. Rule it open, or',
      'fixed if you can cite the change that did it. You may open any file to check; you do not',
      'need to re-read an untouched file only to keep its finding open.',
    ];
  }

  /**
   * Every path the changes reached, under the name it had before them too.
   *
   * The findings were anchored at the last review's head, so a file renamed
   * since is known to them by its old name.
   */
  private _changed(context: ReviewContext): Set<string> {
    const paths = new Set<string>();
    for (const file of context.files) {
      paths.add(file.path);
      if (file.previousPath) paths.add(file.previousPath);
    }
    return paths;
  }

  /** Whether the change reached the file a finding names, or any file it cites. */
  private _touches(finding: Finding, changed: ReadonlySet<string>): boolean {
    return changed.has(finding.path) || finding.evidence.some((cited) => changed.has(cited.path));
  }

  /**
   * One finding, with the fingerprint as its heading.
   *
   * On a line of its own because it is the one part of this the model has to
   * reproduce character for character. Buried in a sentence it gets
   * paraphrased, and a ruling nobody can match to a finding does nothing.
   */
  private _describe(finding: Finding, changed?: ReadonlySet<string>): string[] {
    const out = [
      `## ${finding.id}`,
      `${finding.severity} · ${finding.category} · confidence ${finding.confidence.toFixed(2)}`,
      `${finding.path}:${finding.line}`,
      ...(changed
        ? [this._touches(finding, changed) ? 'Touched by these changes.' : 'Not touched since the last review.']
        : []),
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
