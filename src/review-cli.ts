import { loadConfig, type AgentConfig, type Effort } from './config.js';
import { ProgressReporter } from './progress.js';
import { ReviewRenderer, type RunFooter } from './render.js';
import { buildContext, renderContext, type ReviewContext } from './context.js';
import { collectDiff, resolveCommit, workingState } from './diff.js';
import type { Severity } from './findings.js';
import { readProfile } from './profile.js';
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
    const progress = ProgressReporter.for({
      ...(this._options.quiet !== undefined && { quiet: this._options.quiet }),
      ...(this._options.noProgress !== undefined && { noProgress: this._options.noProgress }),
    });
    progress?.start(
      `${context.totals.files} file(s) against ${context.repo.base} · ${config.model} · ${config.effort} effort`,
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
    });
    const result = refuting ? await this._refute(context, config, reviewed, progress) : reviewed;
    if (refuting) progress?.handle({ type: 'done', findings: result.findings.size });

    // A review that stopped on its ceilings is not a review that passed. It
    // still prints everything it computed — coverage, spend, whatever findings
    // it reached — but a caller gating on the exit code must not read an
    // unfinished run as a clean one.
    const code = result.stopped ? 1 : 0;

    // `--quiet` documents itself as no output and an exit code; the review
    // still runs, so a caller using it as a gate gets the same answer.
    if (this._options.quiet) return code;
    if (this._options.json) {
      await writeOut(JSON.stringify(this._asJson(context, result)) + '\n');
      return code;
    }
    await writeOut(this._render(context, result));
    return code;
  }

  private _asJson(context: ReviewContext, result: ReviewResult): Record<string, unknown> {
    return {
      repo: context.repo,
      verdict: result.verdict.toJSON(),
      // Top level, beside the verdict rather than inside `run`: whether the
      // review finished is the first thing a consumer has to know about it.
      ...(result.stopped && { stopped: result.stopped }),
      summary: result.summary,
      findings: result.findings.toJSON(),
      // Whenever something was taken out, by either hand. `refuted` is separate
      // and stays absent unless a pass ran: an always-present empty block would
      // say a second pass looked and found nothing, which is a different claim
      // from nobody having looked.
      ...(result.findings.suppressed.length > 0 && {
        suppressed: result.findings.suppressed.map((s) => s.toJSON()),
      }),
      ...(result.refuted && { refuted: result.refuted }),
      coverage: {
        changed: result.coverage.changedCount,
        opened: result.coverage.opened,
        unopened: result.coverage.unopened,
        ratio: result.coverage.ratio,
      },
      run: {
        model: result.model,
        effort: result.effort,
        channel: result.channel,
        nudges: result.nudges,
        durationMs: result.durationMs,
        usage: result.usage,
      },
    };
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
  private _render(context: ReviewContext, result: ReviewResult): string {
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
    };

    return ReviewRenderer.for(process.stdout).review(
      result.summary,
      result.findings.bySeverity(),
      result.verdict,
      footer,
      result.findings.suppressed,
    );
  }
}

export async function runReviewCommand(options: ReviewOptions): Promise<number> {
  return new ReviewCommand(options).run();
}

export type { Severity };
