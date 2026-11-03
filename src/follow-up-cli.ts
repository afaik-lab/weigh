import { existsSync } from 'fs';
import { resolve, sep } from 'path';
import type { AgentConfig } from './config.js';
import { Correction, Corrections, FollowUp, LABEL_RULES, Promotion, type Attribution } from './corrections/index.js';
import type { Finding } from './findings.js';
import { Knowledge, type Claim } from './knowledge/index.js';
import { createMemoryStore } from './memory/index.js';
import { ReviewStore, type StoredReview } from './record/index.js';
import { writeOut } from './stdout.js';
import { resolveTarget } from './target.js';

export interface FollowUpOptions {
  /** The message. `"#3 is intentional, we validate at the edge"`. */
  message: string;
  repo?: string;
  /** The review the numbers belong to. Default: the last one of this branch. */
  review?: string;
  json: boolean;
  quiet?: boolean;
  /** Record the ruling without teaching anything from it. */
  noPromote?: boolean;
}

/** A reference, and what it resolved to. */
interface Resolved {
  attribution: Attribution;
  finding: Finding;
}

/**
 * `nimbus answer "#3 is intentional"` — a human ruling, recorded.
 *
 * No re-review, and no model call. The message is about findings a review
 * already printed, so the work is resolving `#3` to the finding that was
 * numbered 3 and writing down what was said about it. Running a review to
 * accept an answer about the last one would cost minutes and dollars to learn
 * nothing new, and would renumber the findings underneath the person typing.
 *
 * Everything is validated before anything is written. A message ruling on three
 * findings where one label is misspelled records none of them: a half-recorded
 * answer is one the person has to read the ledger to understand.
 */
export class FollowUpCommand {
  constructor(
    private readonly _options: FollowUpOptions,
    /**
     * The configuration the flags were already applied to.
     *
     * Passed in rather than loaded here, as the memory and context commands
     * take theirs. Loading a second copy ignored every flag that belongs to
     * the store — `--no-memory`, `--memory-backend`, and `-u`, which decides
     * whose name goes on the ruling.
     */
    private readonly _config: AgentConfig,
  ) {}

  async run(): Promise<number> {
    const target = resolveTarget({ ...(this._options.repo && { repo: this._options.repo }) });
    const review = this._review(target.root, target.branch);
    const resolved = FollowUp.parse(this._options.message).attributions.map((attribution) =>
      this._resolve(attribution, review),
    );

    const by = this._config.memory.userId;
    const corrections = resolved.map(({ attribution, finding }) => {
      const citations = this._check(attribution, finding, target.root);
      return Correction.of({
        label: attribution.label,
        finding,
        ...(attribution.reason && { reason: attribution.reason }),
        citations,
        review: review.id,
        target: target.root,
        branch: target.branch,
        by,
      });
    });

    const ledger = new Corrections();
    // Written after the last one has been checked, so a refusal leaves the
    // ledger exactly as it was.
    for (const correction of corrections) ledger.record(correction);
    const path = ledger.fileFor(target.root);

    // After the ledger, and unable to affect it. The file is the record; a
    // claim is what the next review is told, and a store that is down must not
    // cost someone the ruling they just typed.
    const promoted = await this._promote(corrections, target.root, review);

    if (this._options.quiet) return 0;
    if (this._options.json) {
      await writeOut(
        JSON.stringify({
          type: 'corrections',
          review: review.id,
          path,
          recorded: corrections.map((one) => one.toJSON()),
          promoted: promoted.map((claim) => ({ kind: claim.kind, statement: claim.statement, evidence: claim.evidence })),
        }) + '\n',
      );
      return 0;
    }

    const count = `${corrections.length} correction${corrections.length === 1 ? '' : 's'}`;
    await writeOut(
      [
        `Recorded ${count} against review ${review.id}.`,
        '',
        ...corrections.flatMap((one) => [one.describe(), '']),
        path,
        ...(promoted.length
          ? ['', `Promoted to what this repository is like — ${promoted.length} claim(s):`, '', ...promoted.map((claim) => `  ${claim.kind}: ${claim.statement}`), '']
          : ['']),
      ].join('\n'),
    );
    return 0;
  }

  /**
   * What these rulings teach, written where the next review will read it.
   *
   * The ruling already works without this: the ledger is read on every review,
   * which stops the finding being reported. What a claim adds is that the
   * finding stops being produced — and the two are not the same, because a
   * filter runs forever while a promotion compounds.
   *
   * The review's own head commit travels with the claim, so a later reader can
   * tell how old the code behind the sentence is. `--no-promote` records the
   * ruling and teaches nothing, for a reason that is true of this one branch
   * and that nobody should be told about in every later review.
   */
  private async _promote(
    corrections: readonly Correction[],
    target: string,
    review: StoredReview,
  ): Promise<Claim[]> {
    if (this._options.noPromote) return [];
    const knowledge = new Knowledge(createMemoryStore(this._config.memory), this._config);
    const promotion = new Promotion(knowledge, (message) => this._warn(message));
    // What the store has already learned is not written again — the same
    // check `nimbus corrections promote` makes. Skipped when memory is off,
    // where `of` says so itself; a store that cannot be searched costs this
    // answer its promotion, never the ruling, which is already in the ledger.
    let unlearned = corrections;
    if (promotion.enabled) {
      try {
        unlearned = await promotion.pending(corrections, target);
      } catch (err: any) {
        this._warn(`not promoted — ${err?.message ?? err}`);
        return [];
      }
    }
    return promotion.of(unlearned, target, {
      ...(review.repo.headSha && { commit: review.repo.headSha }),
    });
  }

  private _warn(message: string): void {
    if (!this._options.quiet) process.stderr.write(`Warning: ${message}\n`);
  }

  /**
   * The review the numbers in the message belong to.
   *
   * The last review of this branch, because that is the one whose output is on
   * the screen. A detached HEAD has no branch to narrow by and the most recent
   * review of *some* branch would renumber the message silently, so it is
   * refused and `--review` is the way through.
   */
  private _review(root: string, branch: string | null): StoredReview {
    const store = new ReviewStore();
    if (this._options.review) return store.load(this._options.review, root);

    if (!branch) {
      throw new Error(
        'HEAD is detached, so there is no branch whose last review this is about. Name it: --review <id>.',
      );
    }
    const latest = store.latest(root, branch);
    if (!latest) {
      throw new Error(`No stored review of ${branch} to correct. Run a review first, or name one: --review <id>.`);
    }
    return latest;
  }

  /** `#3`, or a fingerprint, as a finding of that review. */
  private _resolve(attribution: Attribution, review: StoredReview): Resolved {
    const ref = attribution.ref;
    if ('number' in ref) {
      const finding = review.numbered(ref.number);
      if (!finding) {
        const total = review.findings().length;
        throw new Error(
          `Review ${review.id} printed ${total} finding${total === 1 ? '' : 's'}, so there is no #${ref.number}.`,
        );
      }
      return { attribution, finding };
    }

    const finding = review.findings().find((one) => one.id === ref.fingerprint);
    if (!finding) throw new Error(`Review ${review.id} has no finding ${ref.fingerprint}.`);
    return { attribution, finding };
  }

  /**
   * Cite or die.
   *
   * A correction is the one input that can silence a real finding, so the two
   * labels that can do it carry what the finding carried. `incorrect` says the
   * review misread the code, which is answerable only by pointing at what the
   * code says; `intentional` is a claim about the repository, so it needs the
   * claim in words — its evidence is the code the person is calling deliberate,
   * which the finding already names. The three that concede the finding is real
   * justify nothing, because they take nothing away from a later review.
   *
   * Returns the citations that name a file in the tree. The parser catches any
   * word with a slash in it, so "client/server" arrives here too: under
   * `incorrect` a missing file is refused, because the citation is the
   * evidence; under any other label it is dropped as prose that looked like a
   * path, so it neither refuses the ruling nor becomes a glob a promoted claim
   * applies to.
   */
  private _check(attribution: Attribution, finding: Finding, root: string): string[] {
    const rule = LABEL_RULES[attribution.label];
    const about = `${finding.path}:${finding.line}`;

    if (rule.needs !== 'nothing' && !attribution.reason) {
      throw new Error(
        `"${attribution.label}" needs ${rule.needs} — it is a ruling a refute pass may kill a finding on.\n` +
          `  nimbus answer "#1 is ${attribution.label}, <why>"`,
      );
    }
    if (rule.needs === 'a reason and a citation' && attribution.citations.length === 0) {
      throw new Error(
        `"${attribution.label}" says the review misread ${about}, so it needs the code that says otherwise.\n` +
          `  nimbus answer "#1 is incorrect, the guard is at ${finding.path}:${finding.line}"`,
      );
    }

    const cited: string[] = [];
    for (const citation of attribution.citations) {
      // The line part comes off: a citation points at a file, and refusing a
      // ruling because its line number is a few lines out would be pedantry
      // about the part that is allowed to move.
      const path = citation.replace(/:\d+(?:-\d+)?$/, '');
      const full = resolve(root, path);
      // Strict for every token, whatever the label: nothing recorded may point
      // outside the repository.
      if (!full.startsWith(root + sep)) {
        throw new Error(`${citation} is outside the repository. Cite a path inside it.`);
      }
      if (!existsSync(full)) {
        if (rule.needs === 'a reason and a citation') {
          throw new Error(`${citation} is not in this repository, so it cannot be what the code says.`);
        }
        continue;
      }
      cited.push(citation);
    }
    return cited;
  }
}

export async function runFollowUpCommand(options: FollowUpOptions, config: AgentConfig): Promise<number> {
  return new FollowUpCommand(options, config).run();
}
