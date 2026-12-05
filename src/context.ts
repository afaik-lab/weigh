// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ChangedFile, Diff } from './diff.js';
import type { RepoProfile } from './profile.js';
import type { Workspace } from './workspace.js';
import type { Target } from './target.js';

/**
 * Everything the reviewer is handed before it starts reading.
 *
 * The model gets the repository's own facts, the full list of what changed, and
 * as much of the diff as fits — then decides for itself what to open. It is a
 * better triager than a list of exclusion rules: given the file list, it skips
 * the lockfile without being told, and a finding that spans two files does not
 * have to be reassembled from fragments afterwards.
 *
 * What this costs is a guarantee of coverage. So coverage is measured instead:
 * the tools record which changed files were actually read, and the run reports
 * the difference rather than implying it read everything.
 */
export interface ContextFile {
  path: string;
  previousPath: string | null;
  status: ChangedFile['status'];
  additions: number;
  deletions: number;
  binary: boolean;
  /** Whether this file's hunks were inlined, or left for the tools to fetch. */
  inlined: boolean;
}

export interface ReviewContext {
  repo: {
    /** Where the review is read from: the workspace, which may be disposable. */
    root: string;
    /**
     * The repository the review is *about*, which is not always `root`.
     *
     * In worktree mode `root` is a checkout under the cache, keyed to a SHA and
     * deleted when the run ends. Anything that has to recognise this repository
     * on a later run — a stored review, a correction, a remembered convention —
     * keys off this instead.
     */
    target: string;
    branch: string | null;
    base: string;
    baseSha: string;
    headSha: string | null;
    mergeBase: string;
    uncommitted: boolean;
  };
  workspace: { mode: Workspace['mode']; reason: string; submodules: string[] };
  /**
   * The last review, when this context holds only what changed since it.
   *
   * Outside `repo` on purpose. `repo` is what makes two reviews reviews of the
   * same change, and it is stored as is; this says which part of that change
   * was shown this time. `files`, `diff` and `totals` are all scoped to it.
   */
  since?: Since;
  profile: RepoProfile;
  files: ContextFile[];
  /** Hunk text for the files that fit the budget, in the order listed. */
  diff: string;
  totals: { files: number; additions: number; deletions: number };
  /** Chars and a rough token count for what renderContext will produce. */
  estimate: { chars: number; approxTokens: number; filesOmitted: number };
}

/** The review a continuation picks up from, and the commit it saw. */
export interface Since {
  /** The id of the last review. */
  review: string;
  /** The head that review was of. The diff is taken from here. */
  sha: string;
  /**
   * The base that review was against, when the base has moved on since.
   *
   * The diff is then taken from `sha` with the base's new commits merged in,
   * so what the base brought is not shown as a change.
   */
  movedFrom?: { base: string; mergeBase: string };
}

/** Characters of hunk text to inline. Beyond this the tools fetch on demand. */
const DEFAULT_DIFF_BUDGET = 240_000;

/**
 * Paths whose diffs are rarely worth reading in full.
 *
 * A hint for ordering, not a filter: these files still appear in the list, so
 * the model can ask for one. They simply go last, so a budget that runs out
 * spends itself on source rather than on a lockfile.
 *
 * The coverage floor reuses this for a stronger purpose — a run is never sent
 * back to open a lockfile — so a path added here stops being something the
 * reviewer is held to, not merely something it reads late.
 */
export function looksGenerated(path: string): boolean {
  return (
    /(^|\/)(dist|build|out|vendor|node_modules|__snapshots__|\.next|coverage)\//.test(path) ||
    /\.(lock|lockb|snap|min\.js|min\.css|map)$/.test(path) ||
    /(^|\/)(bun\.lock|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|go\.sum|Cargo\.lock|composer\.lock|poetry\.lock|uv\.lock)$/.test(path) ||
    /\.(generated|gen)\.[a-z]+$/.test(path) ||
    /(^|\/)(__generated__|migrations)\//.test(path)
  );
}

/** Source first, generated last; stable within each group. */
function rank(files: ChangedFile[]): ChangedFile[] {
  const source = files.filter((f) => !looksGenerated(f.path));
  const generated = files.filter((f) => looksGenerated(f.path));
  return [...source, ...generated];
}

export interface ContextInput {
  target: Target;
  workspace: Workspace;
  diff: Diff;
  profile: RepoProfile;
  /** Set when `diff` was taken from the last review's head, not the merge base. */
  since?: Since;
  /** Characters of hunk text to inline. */
  diffBudget?: number;
}

export function buildContext(input: ContextInput): ReviewContext {
  const budget = input.diffBudget ?? DEFAULT_DIFF_BUDGET;
  const ordered = rank(input.diff.files);

  const sections: string[] = [];
  const files: ContextFile[] = [];
  let used = 0;

  for (const file of ordered) {
    const text = file.hunks.map((h) => h.text).join('\n');
    const header = `--- ${file.path}${file.previousPath ? ` (renamed from ${file.previousPath})` : ''} ---`;
    const block = `${header}\n${text}`;
    // Binary files have nothing to inline; say so once rather than emitting an
    // empty section the model has to interpret.
    const inlined = !file.binary && text.length > 0 && used + block.length <= budget;
    if (inlined) {
      sections.push(block);
      used += block.length;
    }
    files.push({
      path: file.path,
      previousPath: file.previousPath,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      binary: file.binary,
      inlined,
    });
  }

  const context: ReviewContext = {
    repo: {
      root: input.workspace.root,
      target: input.target.root,
      branch: input.target.branch,
      base: input.diff.base,
      baseSha: input.diff.baseSha,
      headSha: input.diff.headSha,
      mergeBase: input.diff.mergeBase,
      uncommitted: input.diff.uncommitted,
    },
    workspace: {
      mode: input.workspace.mode,
      reason: input.workspace.reason,
      submodules: input.workspace.submodules,
    },
    ...(input.since && { since: input.since }),
    profile: input.profile,
    files,
    diff: sections.join('\n\n'),
    totals: {
      files: files.length,
      additions: files.reduce((n, f) => n + f.additions, 0),
      deletions: files.reduce((n, f) => n + f.deletions, 0),
    },
    estimate: { chars: 0, approxTokens: 0, filesOmitted: files.filter((f) => !f.inlined).length },
  };

  const rendered = renderContext(context);
  context.estimate.chars = rendered.length;
  // Four characters per token is the usual rule of thumb for code. It is an
  // estimate, and labelled as one wherever it is shown.
  context.estimate.approxTokens = Math.round(rendered.length / 4);
  return context;
}

/**
 * The repository's standing facts, as a prompt reads them.
 *
 * Exported because the refute pass is handed the same profile and must read
 * it in the same words. Two renderings of one profile would drift, and the
 * drift would show up as the second pass disagreeing about a convention the
 * first one was told about differently.
 */
export function describeProfile(profile: RepoProfile): string[] {
  const lines: string[] = [];
  if (profile.languages.length) lines.push(`Languages: ${profile.languages.join(', ')}`);
  if (profile.packageManager) lines.push(`Package manager: ${profile.packageManager}`);
  if (profile.testFramework || profile.testConvention) {
    lines.push(
      `Tests: ${profile.testFramework ?? 'unknown runner'}${
        profile.testConvention ? `, named ${profile.testConvention}` : ''
      }`,
    );
  }
  if (profile.conventions.length) lines.push(`Conventions: ${profile.conventions.join('; ')}`);
  const scripts = Object.entries(profile.scripts);
  if (scripts.length) lines.push(`Commands: ${scripts.map(([k, v]) => `${k} = ${v}`).join('; ')}`);
  return lines;
}

/** The context as the model receives it. */
export function renderContext(context: ReviewContext): string {
  const { repo, totals } = context;
  const out: string[] = [];

  out.push('# Repository');
  out.push(...describeProfile(context.profile));
  if (context.workspace.submodules.length) {
    out.push(
      `Submodules (not checked out, so their contents cannot be read): ${context.workspace.submodules.join(', ')}`,
    );
  }

  const branch = repo.uncommitted
    ? `The working tree as it stands, against ${repo.base} (merge base ${repo.mergeBase.slice(0, 8)}).`
    : `${repo.base} (${repo.baseSha.slice(0, 8)}) → ${repo.headSha?.slice(0, 8)}, compared at merge base ${repo.mergeBase.slice(0, 8)}.`;
  const { since } = context;

  out.push('');
  if (since) {
    // Both ranges are named. The model is shown the narrow one and has to know
    // it is narrow — a file missing from this list was not left out of the
    // branch, it simply did not change again.
    out.push('# Changes since the last review');
    out.push(
      `This branch was reviewed at ${since.sha.slice(0, 8)}. Shown here is only what changed since: ${since.sha.slice(0, 8)} → ${
        repo.uncommitted ? 'the working tree' : repo.headSha?.slice(0, 8)
      }.`,
    );
    if (since.movedFrom) {
      // Said because the head now holds commits from the base that were not
      // there at the last review, and none of them are in the list below.
      out.push(
        `That review was against ${since.movedFrom.base} (merge base ${since.movedFrom.mergeBase.slice(0, 8)}). ` +
          'The base has moved on since, and what it brought in is left out of what is shown here.',
      );
    }
    out.push(`The branch as a whole: ${branch}`);
  } else {
    out.push('# Change under review');
    out.push(branch);
  }
  if (repo.branch) out.push(`Branch: ${repo.branch}`);
  out.push(
    `${totals.files} file(s) changed${since ? ' since the last review' : ''}, +${totals.additions} −${totals.deletions}.`,
  );

  out.push('');
  out.push(since ? '# Files changed since the last review' : '# Files changed');
  const width = Math.max(...context.files.map((f) => f.path.length), 1);
  for (const file of context.files) {
    const note = file.binary ? '  binary, no diff' : file.inlined ? '' : '  diff not inlined — read the file if it matters';
    const from = file.previousPath ? `  (was ${file.previousPath})` : '';
    out.push(
      `  ${file.status.padEnd(8)} ${file.path.padEnd(width)}  +${file.additions} −${file.deletions}${from}${note}`,
    );
  }

  if (context.diff) {
    out.push('');
    out.push('# Diff');
    out.push(context.diff);
  }

  return out.join('\n');
}
