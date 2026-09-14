import { resolveTarget } from './target.js';
import { createWorkspace } from './workspace.js';
import { collectDiff, workingState } from './diff.js';
import { readProfile } from './profile.js';
import { buildContext, renderContext, type ReviewContext } from './context.js';
import { writeOut } from './stdout.js';

export interface ReviewOptions {
  repo?: string;
  base?: string;
  head?: string;
  uncommitted?: boolean;
  dryRun: boolean;
  json: boolean;
}

/**
 * Assembles everything a review needs, without calling a model.
 *
 * The pieces exist independently — target, workspace, diff, profile — and this
 * is the first thing that puts them in order. `--dry-run` exists so the bundle
 * can be inspected before anything is spent on it: point nimbus at a real pull
 * request and see exactly what the model would be handed, and what that costs.
 */
export function prepareReview(options: ReviewOptions): { context: ReviewContext; cleanup: () => void } {
  const target = resolveTarget({ ...(options.repo && { repo: options.repo }) });

  // Asked for explicitly, or implied by a dirty tree the user has not committed
  // — reviewing HEAD while they are looking at unstaged edits reports on code
  // that is not what they are about to push.
  const state = workingState(target.root);
  const uncommitted = options.uncommitted ?? false;

  const workspace = createWorkspace({ target, includeUncommitted: uncommitted });

  try {
    const diff = collectDiff({
      root: workspace.root,
      ...(options.base && { base: options.base }),
      ...(options.head && { head: options.head }),
      includeUncommitted: uncommitted,
    });

    const context = buildContext({
      target,
      workspace,
      diff,
      profile: readProfile(workspace.root),
    });

    if (!uncommitted && !state.clean) {
      context.workspace.reason += `; working tree has uncommitted changes (${
        state.staged.length + state.unstaged.length + state.untracked.length
      } path(s)) — pass --uncommitted to review them`;
    }

    return { context, cleanup: workspace.cleanup };
  } catch (err) {
    workspace.cleanup();
    throw err;
  }
}

function summary(context: ReviewContext): string {
  const { repo, totals, estimate } = context;
  const inlined = context.files.filter((f) => f.inlined).length;
  return [
    `workspace   ${context.workspace.mode} — ${context.workspace.reason}`,
    `base        ${repo.base} ${repo.baseSha.slice(0, 8)}`,
    `head        ${repo.uncommitted ? 'working tree' : (repo.headSha?.slice(0, 8) ?? '—')}`,
    `merge base  ${repo.mergeBase.slice(0, 8)}`,
    `changes     ${totals.files} file(s), +${totals.additions} −${totals.deletions}`,
    `diff        ${inlined} of ${totals.files} inlined${estimate.filesOmitted ? `, ${estimate.filesOmitted} left for the tools` : ''}`,
    `context     ~${estimate.approxTokens.toLocaleString()} tokens (${estimate.chars.toLocaleString()} chars, estimated)`,
  ].join('\n');
}

export async function runReviewCommand(options: ReviewOptions): Promise<number> {
  if (!options.dryRun) {
    process.stderr.write(
      'The review engine is not built yet — it arrives with the per-change agent loop.\n' +
        'Use `nimbus review --dry-run` to see the context a review would be given.\n',
    );
    return 1;
  }

  const { context, cleanup } = prepareReview(options);
  try {
    if (options.json) {
      await writeOut(JSON.stringify({ ...context, rendered: renderContext(context) }) + '\n');
    } else {
      await writeOut(`${summary(context)}\n\n${renderContext(context)}\n`);
    }
    return 0;
  } finally {
    cleanup();
  }
}
