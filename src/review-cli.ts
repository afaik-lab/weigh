import { loadConfig, type AgentConfig } from './config.js';
import { buildContext, renderContext, type ReviewContext } from './context.js';
import { collectDiff, workingState } from './diff.js';
import type { Finding, Severity } from './findings.js';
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

    const workspace = createWorkspace({ target, includeUncommitted: uncommitted });

    try {
      const diff = collectDiff({
        root: workspace.root,
        ...(this._options.base && { base: this._options.base }),
        ...(this._options.head && { head: this._options.head }),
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
    });
  }

  // ── Dry run ───────────────────────────────────────────────────────

  private async _showContext(context: ReviewContext): Promise<number> {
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
    const result = await new Reviewer(config).review(context);

    if (this._options.json) {
      await writeOut(JSON.stringify(this._asJson(context, result)) + '\n');
      return 0;
    }
    await writeOut(this._render(context, result));
    return 0;
  }

  private _asJson(context: ReviewContext, result: ReviewResult): Record<string, unknown> {
    return {
      repo: context.repo,
      summary: result.summary,
      findings: result.findings.toJSON(),
      coverage: {
        changed: result.coverage.changedCount,
        opened: result.coverage.opened,
        unopened: result.coverage.unopened,
        ratio: result.coverage.ratio,
      },
      run: {
        model: result.model,
        channel: result.channel,
        durationMs: result.durationMs,
        usage: result.usage,
      },
    };
  }

  /**
   * Findings, grouped by severity and numbered.
   *
   * Numbered because the number is how a finding is referred to later —
   * "#3 is intentional" has to mean the same thing here and in a PR comment.
   */
  private _render(context: ReviewContext, result: ReviewResult): string {
    const out: string[] = [];
    out.push(result.summary.trim(), '');

    if (result.findings.isEmpty) {
      out.push('No findings.', '');
    } else {
      let n = 0;
      for (const [severity, findings] of result.findings.bySeverity()) {
        out.push(`${severity}`);
        for (const finding of findings) out.push(this._renderFinding(finding, ++n));
        out.push('');
      }
    }

    out.push(this._runSummary(context, result));
    return out.join('\n') + '\n';
  }

  private _renderFinding(finding: Finding, n: number): string {
    const lines = [`  ${n}. ${finding.path}:${finding.line}  ${finding.title}`];
    lines.push(`     ${finding.body.replace(/\n+/g, ' ').trim()}`);
    for (const cited of finding.evidence) {
      lines.push(`     ${cited.path}:${cited.line}  ${cited.snippet.trim()}`);
    }
    if (finding.suggestion) lines.push(`     suggested: ${finding.suggestion.replace(/\n+/g, ' ').trim()}`);
    lines.push(`     ${finding.category} · confidence ${finding.confidence.toFixed(2)} · ${finding.id}`);
    return lines.join('\n');
  }

  private _runSummary(context: ReviewContext, result: ReviewResult): string {
    const usage = result.usage;
    const cached = usage.cachedTokens ? ` (${usage.cachedTokens.toLocaleString()} cached)` : '';
    const tokens = `${usage.inputTokens.toLocaleString()} in${cached} / ${usage.outputTokens.toLocaleString()} out`;
    // Absent rather than zero when the server reported no cost accounting —
    // a displayed $0.0000 would read as "this was free".
    const cost = usage.cost !== undefined ? `$${usage.cost.toFixed(4)}` : 'cost unreported';
    return [
      `coverage    ${result.coverage.describe()}`,
      `run         ${result.model} · ${usage.modelCalls} call(s) · ${tokens} · ${cost} · ${(result.durationMs / 1000).toFixed(1)}s`,
      `reported    via ${result.channel === 'report_tool' ? 'report_review tool' : 'final answer'}`,
      `reviewed    ${context.repo.base} ${context.repo.baseSha.slice(0, 8)} → ${
        context.repo.uncommitted ? 'working tree' : (context.repo.headSha?.slice(0, 8) ?? '—')
      }`,
    ].join('\n');
  }
}

export async function runReviewCommand(options: ReviewOptions): Promise<number> {
  return new ReviewCommand(options).run();
}

export type { Severity };
