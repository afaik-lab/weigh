// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { loadConfig, type AgentConfig, type Effort, type MemoryBackendName } from './config.js';
import { ProgressReporter } from './progress.js';
import { ReviewRenderer, type RunFooter } from './format/index.js';
import { buildContext, renderContext, type ReviewContext, type Since } from './context.js';
import { collectDiff, isAncestor as isAncestorOf, resolveCommit, workingState, type Diff } from './diff.js';
import type { FindingSet, Severity } from './findings.js';
import { CorrectionSet, Corrections } from './corrections/index.js';
import { Knowledge, Recall, type Recalled } from './knowledge/index.js';
import { createMemoryStore } from './memory/index.js';
import { readProfile } from './profile.js';
import { ReviewRecord, ReviewStore } from './record/index.js';
import { Continuation, type Reconciliation } from './reconcile/index.js';
import { Reviewer, type ReviewResult } from './reviewer.js';
import { Refuter } from './refute.js';
import { Spend } from './usage.js';
import type { StoppedReason } from './ceilings.js';
import type { ReviewEvent } from './events.js';
import type { ProgressReporter as Progress } from './progress.js';
import { writeOut } from './stdout.js';
import { repoRootOf, resolveTarget, type Target } from './target.js';
import { createWorkspace, type Workspace } from './workspace.js';

export interface ReviewOptions {
  repo?: string;
  base?: string;
  head?: string;
  uncommitted?: boolean;
  dryRun: boolean;
  json: boolean;
  model?: string;
  maxSteps?: number;
  maxCost?: number;
  coverageFloor?: number;
  confidenceFloor?: number;
  /** Confidence a new finding needs on a re-review. Left out, the setting decides. */
  rereviewConfidenceFloor?: number;
  effort?: Effort;
  /**
   * Put the findings to a second call that tries to kill them.
   *
   * Off by default because it roughly doubles what a review costs in calls,
   * and because a review is useful without it. Switching it on is a trade a
   * reader makes knowingly: fewer false positives, a longer run.
   *
   * Left out, the `refute` setting decides. `false` is `--no-refute`, which
   * overrides a setting that turned it on.
   */
  refute?: boolean;
  quiet?: boolean;
  /** Skip the running commentary on stderr. `--quiet` implies it. */
  noProgress?: boolean;
  /**
   * Review as though the branch had never been reviewed before.
   *
   * The per-run form of `continuation: false`. The record is still written —
   * this says not to read one, not to stop keeping them.
   */
  fresh?: boolean;
  /**
   * Keep no record of this review on disk. Mirrors the prompt path's flag.
   *
   * The run is still named: the id is minted whether or not anything is
   * written, so the file stays the record and never becomes the identity.
   */
  noSession?: boolean;
  /**
   * Whose claims, in which store. A review reads memory, so `-u`,
   * `--memory-backend` and `--no-memory` mean here what they mean on every
   * other command: every read is filtered on the user, and recalling under the
   * wrong one looks exactly like an unprimed repository.
   */
  user?: string;
  memoryBackend?: MemoryBackendName;
  noMemory?: boolean;
}

/**
 * The review this run continues, or why the last one of this branch is not it.
 *
 * At most one is set. Neither is a branch never reviewed, or a run told not
 * to look.
 */
interface Predecessor {
  continuation?: Continuation;
  refused?: Refused;
}

/** The newest review of this branch, and why this run cannot continue it. */
interface Refused {
  review: string;
  reason: string;
}

/**
 * Rulings on the last review's findings, recorded since, that a run which
 * stops has to mention.
 */
interface Pending {
  /** `intentional` or `incorrect`: what a re-review would weigh. */
  answerable: number;
  /** `wont-fix` or `out-of-scope`: what the next review that runs takes out. */
  silenced: number;
}

/** What `_prepare` assembles: the full change, and what it was read from. */
interface Prepared {
  context: ReviewContext;
  diff: Diff;
  workspace: Workspace;
  target: Target;
  /** Whether the checkout has work this run leaves out — it was not asked for `--uncommitted`. */
  leftOut: boolean;
}

/**
 * `weigh review` — assemble the context, then either show it or act on it.
 *
 * The assembly is the same either way. `--dry-run` stops before the model call
 * so the bundle and its cost can be inspected before anything is spent; without
 * it, the same bundle goes to the reviewer.
 */
export class ReviewCommand {
  constructor(private readonly _options: ReviewOptions) {}

  async run(): Promise<number> {
    const prepared = this._prepare();
    try {
      const config = this._config();
      // Decided before anything is shown or sent, because it decides what is:
      // a continuation is handed only what changed since the review it
      // continues, and a dry run has to preview that same narrower bundle.
      const predecessor = this._continuation(prepared.context, config);
      const { refused } = predecessor;
      let { continuation } = predecessor;
      const { context, diff } = continuation ? this._sinceLast(prepared, continuation) : prepared;
      // Read before the call, because what a human already said about a
      // finding decides whether this run reports it at all — and, on a commit
      // already reviewed, whether there is anything to run for.
      const answered = this._corrections(context);
      if (continuation && context.since && context.files.length === 0) {
        const rulings = answered.newerThan(continuation.prior.at);
        // Only a ruling the model could act on is worth a call. The prompt is
        // still handed every newer ruling, since one on another finding may
        // bear on these.
        const pending: Pending = {
          answerable: continuation.answerable(rulings).length,
          silenced: continuation.silenced(rulings).length,
        };
        // Not on a run of the working tree. Its record names no commit, so the
        // next run would continue from the older review instead, find the same
        // rulings newer than it, and re-review again — every run, a call each.
        // The rulings are about a commit, and a run of that commit takes them.
        if (pending.answerable === 0 || context.repo.uncommitted) {
          return await this._unchanged(continuation, context.since, prepared.leftOut, pending);
        }
        continuation = continuation.reReviewing(rulings);
      }
      if (this._options.dryRun) return await this._showContext(context, diff, config, continuation, refused);
      return await this._review(context, diff, config, continuation, refused, answered);
    } finally {
      prepared.workspace.cleanup();
    }
  }

  /**
   * Everything up to the model call. Throws with a usable message, never a stack.
   *
   * The diff comes back beside the context because recall queries the hunks
   * themselves, file by file, and the context carries them only as one joined
   * string sized to a prompt budget.
   */
  private _prepare(): Prepared {
    const target = resolveTarget({ ...(this._options.repo && { repo: this._options.repo }) });
    const uncommitted = this._options.uncommitted ?? false;
    const state = workingState(target.root);

    // `--uncommitted` reviews the tree as it stands; `--head` names a commit to
    // review instead. Asking for both has no single answer, and the one it used
    // to pick silently was the wrong one.
    if (this._options.head && uncommitted) {
      throw new Error('--head names a commit to review; --uncommitted reviews the working tree. Pass one.');
    }

    // Resolved here, against the user's checkout, because the workspace is
    // checked out before the diff is collected. Without it `--head` moved the
    // diff and left the tree at HEAD, so every file the model read — and every
    // line a finding was anchored to — came from a different commit than the
    // hunks it was shown.
    const head = this._options.head ? resolveCommit(target.root, this._options.head, 'Head') : undefined;

    const workspace = createWorkspace({
      target,
      ...(head && { sha: head }),
      includeUncommitted: uncommitted,
    });

    try {
      const diff = collectDiff({
        root: workspace.root,
        ...(this._options.base && { base: this._options.base }),
        ...(head && { head }),
        includeUncommitted: uncommitted,
      });

      const context = buildContext({
        target,
        workspace,
        diff,
        profile: readProfile(workspace.root),
      });

      // Reviewing HEAD while the user is looking at unstaged edits reports on
      // code they are not about to push. Say so rather than quietly differing.
      if (!uncommitted && !state.clean) {
        const paths = state.staged.length + state.unstaged.length + state.untracked.length;
        context.workspace.reason += `; working tree has uncommitted changes (${paths} path(s)) — pass --uncommitted to review them`;
      }

      return { context, diff, workspace, target, leftOut: !uncommitted && !state.clean };
    } catch (err) {
      workspace.cleanup();
      throw err;
    }
  }

  /**
   * The change narrowed to what moved since the review being continued.
   *
   * A continuation is there to confirm fixes and catch regressions, so it is
   * shown the commits that came after the last review and nothing else — the
   * rest of the branch was reviewed then, and showing it again is what made a
   * second run cost as much as the first and report a fresh crop of findings.
   *
   * The same workspace, profile and base: only the starting commit changes,
   * so `repo` is identical to the full context's and the record still keys
   * the next run to this branch.
   *
   * When the base has moved on since — merged into the branch, or the branch
   * retargeted to where its own base merged — the diff is taken from the last
   * reviewed commit with the base's new commits merged in, so they are not
   * shown as the author's.
   *
   * A last-reviewed commit this checkout no longer has — collected after a
   * force-push, say — leaves nothing to diff from. The full change is the
   * answer then, which is what a continuation was shown before this existed.
   */
  private _sinceLast(prepared: Prepared, continuation: Continuation): { context: ReviewContext; diff: Diff } {
    const then = continuation.prior.repo;
    const sha = then.headSha;
    if (!sha) return prepared;
    const full = prepared.diff;
    try {
      const diff = collectDiff({
        root: prepared.workspace.root,
        base: full.base,
        ...(full.headSha && { head: full.headSha }),
        includeUncommitted: full.uncommitted,
        since: sha,
        sinceMergeBase: then.mergeBase,
      });
      const since: Since = {
        review: continuation.prior.id,
        sha: diff.since ?? sha,
        ...(then.mergeBase !== full.mergeBase && { movedFrom: { base: then.base, mergeBase: then.mergeBase } }),
      };
      const context = buildContext({
        target: prepared.target,
        workspace: prepared.workspace,
        diff,
        profile: prepared.context.profile,
        since,
      });
      // Carries the note `_prepare` added about uncommitted work.
      context.workspace = prepared.context.workspace;
      return { context, diff };
    } catch (err: any) {
      this._warn(`reviewing the whole branch again — ${err?.message ?? err}`);
      return prepared;
    }
  }

  /**
   * The answer when nothing has changed since the review being continued.
   *
   * No call, no record. The last review is still the latest word on this
   * branch, and a run with nothing to look at could only restate its rulings
   * at the cost of a call — or, worse, invent findings to have something to
   * say. A record of that run would also become the next one's baseline,
   * standing in for the review that did the work.
   *
   * An `intentional` or `incorrect` ruling on one of its findings, recorded
   * since, is something to look at, so it sends the run on as a re-review
   * instead of here. Other rulings come here: they need no judgement, or
   * cannot change this review. So does an `--uncommitted` run, which says how
   * to have the rulings re-reviewed instead.
   *
   * A `wont-fix` or `out-of-scope` recorded since is not applied here. It
   * takes effect at the next review that runs, which needs a new commit, so
   * the message says so instead of listing those findings as standing.
   *
   * Exit 0 either way: the code says whether a review finished, and the one
   * this points at did. A dry run stops here too, since it previews what a
   * review would do.
   */
  private async _unchanged(
    continuation: Continuation,
    since: Since,
    leftOut: boolean,
    pending: Pending,
  ): Promise<number> {
    if (this._options.quiet) return 0;
    const { answerable, silenced } = pending;
    if (this._options.json) {
      const unchanged = {
        review: since.review,
        headSha: since.sha,
        ...(answerable > 0 && { rulings: answerable }),
        ...(silenced > 0 && { silenced }),
      };
      await writeOut(JSON.stringify({ unchanged }) + '\n');
      return 0;
    }
    await writeOut(
      [
        `No changes since review ${since.review} at ${since.sha.slice(0, 8)}; ${this._standing(continuation, silenced)}.`,
        ...(silenced > 0
          ? [
              `${silenced} ruled wont-fix or out-of-scope since — they drop out at the next review that runs, ` +
                'once there is a new commit.',
            ]
          : []),
        ...(answerable > 0
          ? [`${answerable} ruling(s) recorded since — run without --uncommitted to re-review them.`]
          : []),
        ...(leftOut ? ['The working tree has uncommitted changes — pass --uncommitted to review them.'] : []),
        'Pass --fresh to review the whole branch again.',
        '',
      ].join('\n'),
    );
    return 0;
  }

  /** What the stop message says of the last review's findings. */
  private _standing(continuation: Continuation, silenced: number): string {
    const total = continuation.findings.length;
    if (!continuation.rulesOn) return 'it reported no findings';
    if (silenced === 0) return `its ${total} finding(s) stand`;
    return `${total - silenced} of its ${total} finding(s) stand`;
  }

  private _config(): AgentConfig {
    const config = loadConfig({
      ...(this._options.model && { model: this._options.model }),
      ...(this._options.maxSteps !== undefined && { maxSteps: this._options.maxSteps }),
      ...(this._options.maxCost !== undefined && { maxCost: this._options.maxCost }),
      ...(this._options.coverageFloor !== undefined && { coverageFloor: this._options.coverageFloor }),
      ...(this._options.confidenceFloor !== undefined && { confidenceFloor: this._options.confidenceFloor }),
      ...(this._options.rereviewConfidenceFloor !== undefined && {
        rereviewConfidenceFloor: this._options.rereviewConfidenceFloor,
      }),
      ...(this._options.effort !== undefined && { effort: this._options.effort }),
    }, this._repoRoot());
    // After loadConfig, as applyOverrides does for every other command, so a
    // flag means the same thing whichever command it is passed to.
    if (this._options.user) config.memory.userId = this._options.user;
    if (this._options.memoryBackend) config.memory.backend = this._options.memoryBackend;
    if (this._options.noMemory) config.memory.enabled = false;
    return config;
  }

  /** Where the shared `.weigh.json` is read from: the repository under review. */
  private _repoRoot(): { repoRoot?: string } {
    const repoRoot = repoRootOf(this._options.repo);
    return repoRoot ? { repoRoot } : {};
  }

  // ── Dry run ───────────────────────────────────────────────────────

  private async _showContext(
    context: ReviewContext,
    diff: Diff,
    config: AgentConfig,
    continuation: Continuation | undefined,
    refused: Refused | undefined,
  ): Promise<number> {
    if (this._options.quiet) return 0;
    // Recalled here too, and at the cost of the same reads a review would
    // make. A dry run is what anyone inspects before spending money on a
    // call, and one that showed the diff while leaving out what Weigh is
    // about to say about the repository would be a preview of something else.
    const recalled = await this._recall(context, diff, config);
    const knowledge = recalled && !recalled.isEmpty ? recalled : undefined;
    // The findings the review will rule on, as they follow the change in the
    // prompt. Left out, a dry run of a continuation would show neither that
    // text nor its size, and the size is most of what a dry run is for.
    const carried = continuation?.rulesOn ? { continuation, brief: continuation.render(context) } : undefined;

    if (this._options.json) {
      await writeOut(
        JSON.stringify({
          ...context,
          ...(knowledge && { recalled: knowledge.toJSON() }),
          ...(carried && {
            carried: {
              review: carried.continuation.prior.id,
              findings: carried.continuation.findings.length,
              ...(carried.continuation.isReReview && { rulings: carried.continuation.rulings.length }),
              rendered: carried.brief,
            },
          }),
          ...(refused && { refused }),
          rendered: renderContext(context),
        }) + '\n',
      );
      return 0;
    }
    await writeOut(
      [
        this._contextSummary(context, knowledge, carried, refused),
        '',
        ...(knowledge ? [knowledge.render(), ''] : []),
        renderContext(context),
        '',
        ...(carried ? [carried.brief, ''] : []),
      ].join('\n'),
    );
    return 0;
  }

  private _contextSummary(
    context: ReviewContext,
    recalled?: Recalled,
    carried?: { continuation: Continuation; brief: string },
    refused?: Refused,
  ): string {
    const { repo, totals, estimate } = context;
    const { since } = context;
    const inlined = context.files.filter((f) => f.inlined).length;
    return [
      `workspace   ${context.workspace.mode} — ${context.workspace.reason}`,
      `base        ${repo.base} ${repo.baseSha.slice(0, 8)}`,
      `head        ${repo.uncommitted ? 'working tree' : (repo.headSha?.slice(0, 8) ?? '—')}`,
      `merge base  ${repo.mergeBase.slice(0, 8)}`,
      ...(since ? [`since       ${since.sha.slice(0, 8)} (review ${since.review})`] : []),
      ...(carried?.continuation.isReReview
        ? [`re-review   no changes; ${carried.continuation.rulings.length} ruling(s) recorded since`]
        : []),
      ...(since?.movedFrom
        ? [
            `base moved  from ${since.movedFrom.base} at ${since.movedFrom.mergeBase.slice(0, 8)}; ` +
              'what it brought in is left out',
          ]
        : []),
      ...(refused ? [`fresh       last review ${refused.review} ${refused.reason}`] : []),
      `changes     ${totals.files} file(s), +${totals.additions} −${totals.deletions}`,
      `diff        ${inlined} of ${totals.files} inlined${
        estimate.filesOmitted ? `, ${estimate.filesOmitted} left for the tools` : ''
      }`,
      // The chars are said here because the estimate below is the context's
      // own and does not know about this block.
      ...(recalled
        ? [`recalled    ${recalled.describe()} (${recalled.render().length.toLocaleString()} chars)`]
        : []),
      // Likewise outside the estimate.
      ...(carried
        ? [
            `carried     ${carried.continuation.findings.length} finding(s) from review ${
              carried.continuation.prior.id
            } (${carried.brief.length.toLocaleString()} chars)`,
          ]
        : []),
      `context     ~${estimate.approxTokens.toLocaleString()} tokens (${estimate.chars.toLocaleString()} chars, estimated)`,
    ].join('\n');
  }

  // ── Review ────────────────────────────────────────────────────────

  private async _review(
    context: ReviewContext,
    diff: Diff,
    config: AgentConfig,
    continuation: Continuation | undefined,
    refused: Refused | undefined,
    answered: CorrectionSet,
  ): Promise<number> {
    // Minted before the call, so a run that stops early is still a run with a
    // name — and so the id never depends on what the model did.
    const runId = ReviewRecord.newId();
    // Before the progress line, because what the review was told is part of
    // what it is about to do — and before the call, because the whole point of
    // a recalled convention is a finding that is never born.
    const recalled = await this._recall(context, diff, config);
    const progress = ProgressReporter.for({
      ...(this._options.quiet !== undefined && { quiet: this._options.quiet }),
      ...(this._options.noProgress !== undefined && { noProgress: this._options.noProgress }),
    });
    progress?.start(
      [
        context.since
          ? `${context.totals.files} file(s) since ${context.since.sha.slice(0, 8)}`
          : `${context.totals.files} file(s) against ${context.repo.base}`,
        `${config.model} · ${config.effort} effort`,
        // Worth saying before the run rather than after: it changes what the
        // model is asked for, and a reader watching a review of a branch they
        // have reviewed before should see which one it is standing on.
        ...(continuation ? [this._continuing(continuation)] : []),
        ...(refused ? [`fresh: last review ${refused.review} ${refused.reason}`] : []),
        ...(recalled && !recalled.isEmpty ? [recalled.describe()] : []),
        ...(answered.isEmpty ? [] : [answered.describe()]),
      ].join(' · '),
    );

    // `done` writes the blank line that separates the progress from the
    // report, so it has to be the last thing printed. When a refute pass
    // follows, the review is not the last thing to happen.
    const refuting = this._options.refute ?? config.refute;
    const relay = (event: ReviewEvent) => {
      if (refuting && event.type === 'done') return;
      progress?.handle(event);
    };

    const reviewed = await new Reviewer(config).review(context, {
      ...(progress && { onEvent: relay }),
      ...(continuation && { continuation }),
      ...(recalled && !recalled.isEmpty && { knowledge: recalled }),
      ...(answered.isEmpty ? {} : { corrections: answered }),
    });
    const result = refuting ? await this._refute(context, config, reviewed, progress, answered) : reviewed;
    if (refuting) progress?.handle({ type: 'done', findings: result.findings.size });

    // Written before anything is printed, and in every output mode. The record
    // is not a presentation of the review — it is the review, and `--quiet`
    // asks for no output rather than for no run.
    const record = new ReviewRecord(runId, context, result, new Date(), {
      confidenceFloor: config.confidenceFloor,
      rereviewConfidenceFloor: config.rereviewConfidenceFloor,
      ...(recalled && !recalled.isEmpty && { recalled: recalled.describe() }),
      ...(continuation?.isReReview && { rulings: continuation.rulings.length }),
    });
    const saved = this._save(record, config);

    // A review that stopped on its ceilings is not a review that passed. It
    // still prints everything it computed — coverage, spend, whatever findings
    // it reached — but a caller gating on the exit code must not read an
    // unfinished run as a clean one.
    const code = result.stopped ? 1 : 0;

    // `--quiet` documents itself as no output and an exit code; the review
    // still runs, so a caller using it as a gate gets the same answer.
    if (this._options.quiet) return code;
    if (this._options.json) {
      await writeOut(JSON.stringify(record.toJSON()) + '\n');
      return code;
    }
    await writeOut(this._render(context, result, recalled, continuation, saved));
    return code;
  }

  /** The progress line's account of the review this run continues. */
  private _continuing(continuation: Continuation): string {
    const { id } = continuation.prior;
    if (!continuation.rulesOn) return `continuing ${id} · nothing to rule on`;
    const findings = `${continuation.findings.length} finding(s) to rule on`;
    if (!continuation.isReReview) return `continuing ${id} · ${findings}`;
    return `re-reviewing ${id} · ${findings} · ${continuation.rulings.length} ruling(s) since`;
  }

  /**
   * What Weigh knows about this repository that bears on this change.
   *
   * Nothing here may cost the run its review. A store that is down, a claim
   * that cannot be read, a query that fails — each of those costs this review
   * its context, which is a worse review and not a failed one, and the reason
   * goes to stderr where a reader can see why the report reads as though
   * nothing was remembered.
   */
  private async _recall(
    context: ReviewContext,
    diff: Diff,
    config: AgentConfig,
  ): Promise<Recalled | undefined> {
    if (!config.knowledge.enabled) return undefined;
    const knowledge = new Knowledge(createMemoryStore(config.memory), config);
    // Not the same no as the one above. That one is a choice — review this
    // change without being told anything — and this one is an absence, which
    // `weigh doctor` already reports. Both stop here rather than carrying on
    // to an empty block: the caller cannot tell the difference, since it drops
    // an empty recall anyway, but a disabled store would be read fifteen times
    // to be told nothing.
    if (!knowledge.enabled) return undefined;
    try {
      return await new Recall(knowledge, config.knowledge, (message) => this._warn(message)).for({
        target: context.repo.target,
        branch: context.repo.branch,
        files: diff.files,
      });
    } catch (err: any) {
      this._warn(`nothing recalled about this repository — ${err?.message ?? err}`);
      return undefined;
    }
  }

  /**
   * The review this run continues, if it continues one.
   *
   * Switched off, the store is not even read: a fresh review is one that does
   * not know what came before, and reading a record it has been told to ignore
   * would only produce a warning nobody asked for.
   */
  private _continuation(context: ReviewContext, config: AgentConfig): Predecessor {
    // Read before the review runs, and necessarily before this one is saved:
    // the store would otherwise hand back the record we are about to write.
    if (this._options.fresh || !config.continuation) return {};
    // Keyed to the branch rather than to the repository: another branch's
    // findings are about a different change. A detached HEAD has none.
    const branch = context.repo.branch;
    if (!branch) return {};
    // Asked of the workspace, which holds every commit the diff was read from.
    const isAncestor = (ancestor: string, descendant: string) =>
      isAncestorOf(context.repo.root, ancestor, descendant);
    // Reading is not writing, so `--no-session` does not suppress this. That
    // flag says to keep no record of *this* run.
    try {
      const store = new ReviewStore();
      const continuation = Continuation.latest(store.history(context.repo.target, branch), context, isAncestor);
      if (continuation) return { continuation };
      // The newest one, because it is the one the reader remembers running.
      // Without a reason, a fresh review of a branch they reviewed an hour
      // ago reads as Weigh having lost it.
      const newest = store.latest(context.repo.target, branch);
      const reason = newest && Continuation.refusal(newest, context, isAncestor);
      return reason ? { refused: { review: newest.id, reason } } : {};
    } catch (err: any) {
      // A record that cannot be read costs this run its comparison, not its
      // review.
      this._warn(`could not read the last review — ${err?.message ?? err}`);
      return {};
    }
  }

  /**
   * What a human has already ruled about findings in this repository.
   *
   * A failed read costs the run its rulings, never its review. The set comes
   * back empty, so nothing is silenced and nothing is grounded, and the review
   * says too much rather than too little. The reason goes to stderr. In the
   * direction that drops a finding, "could not check" must never come out as
   * "nobody ruled".
   *
   * `--fresh` skips it. That flag asks for a review standing on nothing but
   * the change in front of it, which is what makes two runs of a branch
   * comparable. A suppression would make them differ for a reason that has
   * nothing to do with the prompt.
   */
  private _corrections(context: ReviewContext): CorrectionSet {
    if (this._options.fresh) return CorrectionSet.empty();
    const { target, branch } = context.repo;
    try {
      return CorrectionSet.of(new Corrections().inForce(target, branch));
    } catch (err: any) {
      this._warn(`rulings not applied — ${err?.message ?? err}`);
      return CorrectionSet.empty();
    }
  }

  /** Stderr, where it is visible without being part of the report. */
  private _warn(message: string): void {
    if (!this._options.quiet) process.stderr.write(`Warning: ${message}\n`);
  }

  /**
   * Writes the review where a later run can find it, and returns the path.
   *
   * Nothing downstream may fail because of this. The findings are already in
   * hand; a record that cannot be written costs the next run its history, not
   * this one its review. So the reason goes to stderr, where it is visible
   * without being part of the report — and not at all under `--quiet`, which
   * promises an exit code and nothing else.
   */
  private _save(record: ReviewRecord, config: AgentConfig): string | undefined {
    if (!config.sessionEnabled || this._options.noSession) return undefined;
    try {
      return new ReviewStore().save(record);
    } catch (err: any) {
      this._warn(`review not saved — ${err?.message ?? err}`);
      return undefined;
    }
  }

  /**
   * The second pass, and the accounting that makes it one review.
   *
   * Not run on a review that did not finish. Its findings are the ones it
   * managed to reach, its budget is spent, and paying for a second call to
   * take some of them away is the wrong thing to do with what is left. The
   * reason is recorded rather than silently skipped, so a reader who asked
   * for `--refute` learns why they did not get one.
   */
  private async _refute(
    context: ReviewContext,
    config: AgentConfig,
    result: ReviewResult,
    progress: Progress | undefined,
    answered: CorrectionSet,
  ): Promise<ReviewResult> {
    if (result.stopped) {
      return this._notRefuted(result, 'error', 'it was not run — the review itself did not finish.');
    }

    // A call given no budget is a call that fails, and it would fail after
    // spawning a subprocess and reporting a ceiling nobody can act on. Saying
    // so costs nothing and reads as what it is.
    const budget = Refuter.remainingBudget(config.maxCost, result.usage.cost);
    if (budget === 0) {
      return this._notRefuted(result, 'cost', 'it was not run — the review used the whole --max-cost ceiling.');
    }

    const before = result.findings;
    // The rulings are matched against this subset, so applying them to the
    // whole set below can take nothing else out — a carried finding is out of
    // the pass's reach even if it names that finding's fingerprint.
    const candidates = this._refutable(result);
    const carried = before.size - candidates.size;
    // No heading when there is nothing to rule on: `Refuter` makes no call in
    // that case, and a heading over no tool calls reads as a pass that hung.
    if (!candidates.isEmpty) {
      progress?.refuting(
        [
          `${candidates.size}${result.reconciled ? ' new' : ''} finding${candidates.size === 1 ? '' : 's'}`,
          ...(carried > 0 ? [`${carried} from the last review not re-checked`] : []),
          result.model,
        ].join(' · '),
      );
    }

    const pass = await new Refuter(config).refute(candidates, context, {
      ...(progress && { onEvent: (event) => progress.handle(event) }),
      // What is left of the ceiling, not a second helping of it.
      maxCost: budget,
      ...(answered.isEmpty ? {} : { corrections: answered }),
    });

    // The same set the brief was built from. A pass briefed with a ruling and
    // then judged against a different ledger could be told that its own ground
    // does not exist.
    const findings = pass.rulings.applyTo(before, answered);
    // What this pass took, not what the set carries: the confidence floor has
    // already put its own withheld findings in there, and counting those as
    // refute kills would credit the second call with work it never did.
    const dropped = findings.suppressed.length - before.suppressed.length;
    return {
      ...result,
      findings,
      // The recommendation was formed against findings that are no longer all
      // there. Left alone it would print BLOCK over a report whose only high
      // finding is listed as dropped — and the recommendation is the one
      // thing a reader or a gate acts on.
      verdict: result.verdict.afterRefute(before, findings),
      // One review, whatever it took to produce. A footer showing the first
      // call's spend under a report the second call changed would be a figure
      // about something the reader is not looking at.
      usage: Spend.merge(result.usage, pass.usage),
      durationMs: result.durationMs + pass.durationMs,
      refuted: {
        dropped,
        kept: candidates.size - dropped,
        ...(carried > 0 && { carried }),
        ...(pass.stopped && { stopped: pass.stopped }),
        usage: pass.usage,
        durationMs: pass.durationMs,
      },
    };
  }

  /**
   * What a refute pass is shown: on a continuation, only what this run
   * reported for the first time. Carried findings were judged when they were
   * first reported.
   *
   * One place, so a pass that ran and one that did not count `kept` and
   * `carried` over the same split.
   */
  private _refutable(result: ReviewResult): FindingSet {
    return result.reconciled ? result.reconciled.newIn(result.findings) : result.findings;
  }

  /** A review the pass never ran on, and the reason it did not. */
  private _notRefuted(result: ReviewResult, reason: StoppedReason['reason'], detail: string): ReviewResult {
    const shown = this._refutable(result).size;
    const carried = result.findings.size - shown;
    return {
      ...result,
      refuted: {
        dropped: 0,
        kept: shown,
        ...(carried > 0 && { carried }),
        stopped: { reason, detail },
        usage: Spend.none(),
        durationMs: 0,
      },
    };
  }

  /** The footer's account of the review this run continued. */
  private _continued(reconciled: Reconciliation, continuation: Continuation | undefined): string {
    // The same commit, so "shown changes since" would name the commit it
    // was already at. What it was shown instead is the rulings.
    if (continuation?.isReReview) {
      return `${reconciled.against} · re-reviewed for ${continuation.rulings.length} ruling(s) recorded since`;
    }
    if (reconciled.since) return `${reconciled.against} · shown changes since ${reconciled.since.slice(0, 8)}`;
    return reconciled.against;
  }

  /** Layout lives in ReviewRenderer; this only supplies the facts. */
  private _render(
    context: ReviewContext,
    result: ReviewResult,
    recalled: Recalled | undefined,
    continuation: Continuation | undefined,
    saved?: string,
  ): string {
    const config = this._config();
    const withheld = result.findings.suppressed.filter((s) => s.ground === 'confidence').length;
    const heldBack = result.findings.suppressed.filter((s) => s.ground === 'rereview').length;
    const footer: RunFooter = {
      coverage: result.coverage.describe(),
      coverageRatio: result.coverage.ratio,
      model: result.model,
      effort: result.effort,
      channel: result.channel,
      ...(result.stopped && { stopped: result.stopped.detail }),
      nudges: result.nudges,
      ...(withheld > 0 && { withheld: { count: withheld, floor: config.confidenceFloor } }),
      ...(heldBack > 0 && { heldBack: { count: heldBack, floor: config.rereviewConfidenceFloor } }),
      ...(result.refuted && {
        refuted: {
          dropped: result.refuted.dropped,
          kept: result.refuted.kept,
          ...(result.refuted.carried && { carried: result.refuted.carried }),
          ...(result.refuted.stopped && { stopped: result.refuted.stopped.detail }),
        },
      }),
      modelCalls: result.usage.modelCalls,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      cachedTokens: result.usage.cachedTokens,
      ...(result.usage.cost !== undefined && { cost: result.usage.cost }),
      durationMs: result.durationMs,
      base: context.repo.base,
      baseSha: context.repo.baseSha,
      head: context.repo.uncommitted ? 'working tree' : (context.repo.headSha?.slice(0, 8) ?? '—'),
      ...(recalled && !recalled.isEmpty && { recalled: recalled.describe() }),
      ...(result.reconciled && { continued: this._continued(result.reconciled, continuation) }),
      ...(saved && { saved }),
    };

    return ReviewRenderer.for(process.stdout).review(
      result.summary,
      result.findings.bySeverity(),
      result.verdict,
      footer,
      result.findings.suppressed,
      result.reconciled,
    );
  }
}

export async function runReviewCommand(options: ReviewOptions): Promise<number> {
  return new ReviewCommand(options).run();
}

export type { Severity };
