import { loadConfig, type AgentConfig, type Effort } from './config.js';
import { ProgressReporter } from './progress.js';
import { ReviewRenderer, type RunFooter } from './render.js';
import { buildContext, renderContext, type ReviewContext } from './context.js';
import { collectDiff, resolveCommit, workingState } from './diff.js';
import type { Severity } from './findings.js';
import { readProfile } from './profile.js';
import { Reviewer, type ReviewResult } from './reviewer.js';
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
  effort?: Effort;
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

    const result = await new Reviewer(config).review(context, {
      ...(progress && { onEvent: (event) => progress.handle(event) }),
    });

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
      // Only when a pass ran. An always-present empty array would say a second
      // pass looked and found nothing to drop, which is a different claim.
      ...(result.refuted && {
        refuted: result.refuted,
        suppressed: result.findings.suppressed.map((s) => s.toJSON()),
      }),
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

  /** Layout lives in ReviewRenderer; this only supplies the facts. */
  private _render(context: ReviewContext, result: ReviewResult): string {
    const footer: RunFooter = {
      coverage: result.coverage.describe(),
      coverageRatio: result.coverage.ratio,
      model: result.model,
      effort: result.effort,
      channel: result.channel,
      ...(result.stopped && { stopped: result.stopped.detail }),
      nudges: result.nudges,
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
