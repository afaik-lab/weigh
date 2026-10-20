import { loadConfig, type AgentConfig, type Effort } from './config.js';
import { ProgressReporter } from './progress.js';
import { ReviewRenderer, type RunFooter } from './render.js';
import { buildContext, renderContext, type ReviewContext } from './context.js';
import { collectDiff, resolveCommit, workingState } from './diff.js';
import type { Severity } from './findings.js';
import { readProfile } from './profile.js';
import { ReviewRecord, ReviewStore, type StoredReview } from './record/index.js';
import { Continuation } from './reconcile/index.js';
import { Reviewer, type ReviewResult } from './reviewer.js';
import { Refuter } from './refute.js';
import { Spend } from './usage.js';
import type { StoppedReason } from './ceilings.js';
import type { ReviewEvent } from './events.js';
import type { ProgressReporter as Progress } from './progress.js';
import { writeOut } from './stdout.js';
import { resolveTarget } from './target.js';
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
  effort?: Effort;
  /**
   * Put the findings to a second call that tries to kill them.
   *
   * Off by default because it roughly doubles what a review costs in calls,
   * and because a review is useful without it. Switching it on is a trade a
   * reader makes knowingly: fewer false positives, a longer run.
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
}

/**
 * `nimbus review` — assemble the context, then either show it or act on it.
 *
 * The assembly is the same either way. `--dry-run` stops before the model call
 * so the bundle and its cost can be inspected before anything is spent; without
 * it, the same bundle goes to the reviewer.
 */
export class ReviewCommand {
  constructor(private readonly _options: ReviewOptions) {}

  async run(): Promise<number> {
    const { context, workspace } = this._prepare();
    try {
      if (this._options.dryRun) return await this._showContext(context);
      return await this._review(context);
    } finally {
      workspace.cleanup();
    }
  }

  /** Everything up to the model call. Throws with a usable message, never a stack. */
  private _prepare(): { context: ReviewContext; workspace: Workspace } {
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

      return { context, workspace };
    } catch (err) {
      workspace.cleanup();
      throw err;
    }
  }

  private _config(): AgentConfig {
    return loadConfig({
      ...(this._options.model && { model: this._options.model }),
      ...(this._options.maxSteps !== undefined && { maxSteps: this._options.maxSteps }),
      ...(this._options.maxCost !== undefined && { maxCost: this._options.maxCost }),
      ...(this._options.coverageFloor !== undefined && { coverageFloor: this._options.coverageFloor }),
      ...(this._options.confidenceFloor !== undefined && { confidenceFloor: this._options.confidenceFloor }),
      ...(this._options.effort !== undefined && { effort: this._options.effort }),
    });
  }

  // ── Dry run ───────────────────────────────────────────────────────

  private async _showContext(context: ReviewContext): Promise<number> {
    if (this._options.quiet) return 0;
    if (this._options.json) {
      await writeOut(JSON.stringify({ ...context, rendered: renderContext(context) }) + '\n');
      return 0;
    }
    await writeOut(`${this._contextSummary(context)}\n\n${renderContext(context)}\n`);
    return 0;
  }

  private _contextSummary(context: ReviewContext): string {
    const { repo, totals, estimate } = context;
    const inlined = context.files.filter((f) => f.inlined).length;
    return [
      `workspace   ${context.workspace.mode} — ${context.workspace.reason}`,
      `base        ${repo.base} ${repo.baseSha.slice(0, 8)}`,
      `head        ${repo.uncommitted ? 'working tree' : (repo.headSha?.slice(0, 8) ?? '—')}`,
      `merge base  ${repo.mergeBase.slice(0, 8)}`,
      `changes     ${totals.files} file(s), +${totals.additions} −${totals.deletions}`,
      `diff        ${inlined} of ${totals.files} inlined${
        estimate.filesOmitted ? `, ${estimate.filesOmitted} left for the tools` : ''
      }`,
      `context     ~${estimate.approxTokens.toLocaleString()} tokens (${estimate.chars.toLocaleString()} chars, estimated)`,
    ].join('\n');
  }

  // ── Review ────────────────────────────────────────────────────────

  private async _review(context: ReviewContext): Promise<number> {
    const config = this._config();
    // Minted before the call, so a run that stops early is still a run with a
    // name — and so the id never depends on what the model did.
    const runId = ReviewRecord.newId();
    // Read before the review runs, and necessarily before this one is saved:
    // `latest` would otherwise hand back the record we are about to write.
    const continuation = this._continuation(context, config);
    const progress = ProgressReporter.for({
      ...(this._options.quiet !== undefined && { quiet: this._options.quiet }),
      ...(this._options.noProgress !== undefined && { noProgress: this._options.noProgress }),
    });
    progress?.start(
      [
        `${context.totals.files} file(s) against ${context.repo.base}`,
        `${config.model} · ${config.effort} effort`,
        // Worth saying before the run rather than after: it changes what the
        // model is asked for, and a reader watching a review of a branch they
        // have reviewed before should see which one it is standing on.
        ...(continuation
          ? [`continuing ${continuation.prior.id} · ${continuation.findings.length} finding(s) to rule on`]
          : []),
      ].join(' · '),
    );

    // `done` writes the blank line that separates the progress from the
    // report, so it has to be the last thing printed. When a refute pass
    // follows, the review is not the last thing to happen.
    const refuting = Boolean(this._options.refute);
    const relay = (event: ReviewEvent) => {
      if (refuting && event.type === 'done') return;
      progress?.handle(event);
    };

    const reviewed = await new Reviewer(config).review(context, {
      ...(progress && { onEvent: relay }),
      ...(continuation && { continuation }),
    });
    const result = refuting ? await this._refute(context, config, reviewed, progress) : reviewed;
    if (refuting) progress?.handle({ type: 'done', findings: result.findings.size });

    // Written before anything is printed, and in every output mode. The record
    // is not a presentation of the review — it is the review, and `--quiet`
    // asks for no output rather than for no run.
    const record = new ReviewRecord(runId, context, result);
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
    await writeOut(this._render(context, result, saved));
    return code;
  }

  /**
   * The review this run continues, if it continues one.
   *
   * Switched off, the store is not even read: a fresh review is one that does
   * not know what came before, and reading a record it has been told to ignore
   * would only produce a warning nobody asked for.
   */
  private _continuation(context: ReviewContext, config: AgentConfig): Continuation | undefined {
    if (this._options.fresh || !config.continuation) return undefined;
    return Continuation.from(this._prior(context), context);
  }

  /**
   * The last review of this branch, when there is one.
   *
   * Keyed to the branch rather than to the repository: another branch's
   * findings are about a different change. Whether it is usable as a baseline
   * is `Continuation.from`'s judgement, not this method's — all this does is
   * find the most recent candidate.
   *
   * Reading is not writing, so `--no-session` does not suppress it. That flag
   * says to keep no record of *this* run.
   */
  private _prior(context: ReviewContext): StoredReview | undefined {
    const branch = context.repo.branch;
    if (!branch) return undefined;
    try {
      return new ReviewStore().latest(context.repo.target, branch);
    } catch (err: any) {
      // A record that cannot be read costs this run its comparison, not its
      // review.
      this._warn(`could not read the last review — ${err?.message ?? err}`);
      return undefined;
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
    // No heading when there is nothing to rule on: `Refuter` makes no call in
    // that case, and a heading over no tool calls reads as a pass that hung.
    if (!before.isEmpty) {
      progress?.refuting(`${before.size} finding${before.size === 1 ? '' : 's'} · ${result.model}`);
    }

    const pass = await new Refuter(config).refute(before, context, {
      ...(progress && { onEvent: (event) => progress.handle(event) }),
      // What is left of the ceiling, not a second helping of it.
      maxCost: budget,
    });

    const findings = pass.rulings.applyTo(before);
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
        kept: findings.size,
        ...(pass.stopped && { stopped: pass.stopped }),
        usage: pass.usage,
        durationMs: pass.durationMs,
      },
    };
  }

  /** A review the pass never ran on, and the reason it did not. */
  private _notRefuted(result: ReviewResult, reason: StoppedReason['reason'], detail: string): ReviewResult {
    return {
      ...result,
      refuted: {
        dropped: 0,
        kept: result.findings.size,
        stopped: { reason, detail },
        usage: Spend.none(),
        durationMs: 0,
      },
    };
  }

  /** Layout lives in ReviewRenderer; this only supplies the facts. */
  private _render(context: ReviewContext, result: ReviewResult, saved?: string): string {
    const config = this._config();
    const withheld = result.findings.suppressed.filter((s) => s.ground === 'confidence').length;
    const footer: RunFooter = {
      coverage: result.coverage.describe(),
      coverageRatio: result.coverage.ratio,
      model: result.model,
      effort: result.effort,
      channel: result.channel,
      ...(result.stopped && { stopped: result.stopped.detail }),
      nudges: result.nudges,
      ...(withheld > 0 && { withheld: { count: withheld, floor: config.confidenceFloor } }),
      ...(result.refuted && {
        refuted: {
          dropped: result.refuted.dropped,
          kept: result.refuted.kept,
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
      ...(result.reconciled && { continued: result.reconciled.against }),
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
