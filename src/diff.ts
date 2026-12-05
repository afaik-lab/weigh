// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import parseDiff from 'parse-diff';
import { spawnSync } from 'child_process';

/**
 * What changed, and where it lives in the head tree.
 *
 * Head-line mapping is the part that matters downstream: a finding has to point
 * at a line in the tree being reviewed, so it can be turned into a permalink
 * and anchored to content that survives a rebase.
 */
export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface Hunk {
  /** The @@ header, verbatim. */
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Lines in the head file this hunk introduced. Empty for a pure deletion. */
  addedLines: number[];
  /** The hunk as text, including its header — what a prompt gets shown. */
  text: string;
}

export interface ChangedFile {
  /** Path in the head tree. For a deletion, the path it had. */
  path: string;
  /** Set only for a rename, giving the path it came from. */
  previousPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** No hunks to read. Reported so it is skipped deliberately, not silently. */
  binary: boolean;
  hunks: Hunk[];
}

export interface Diff {
  /** The ref as asked for, before resolution. */
  base: string;
  baseSha: string;
  /** Null when the head is the working tree rather than a commit. */
  headSha: string | null;
  /** Where the branch left the base. The diff is taken from here. */
  mergeBase: string;
  /** True when the working tree, not a commit, is being reviewed. */
  uncommitted: boolean;
  /**
   * The commit the files were diffed from, when it is not the merge base.
   *
   * Set on a continuation, where only what changed since the last review is
   * shown. `mergeBase` still names where the branch left the base, because
   * that is what decides whether two reviews are of the same change.
   */
  since?: string;
  files: ChangedFile[];
}

export interface WorkingState {
  staged: string[];
  unstaged: string[];
  untracked: string[];
  get clean(): boolean;
}

function git(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const proc = spawnSync('git', args, { cwd, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: proc.status === 0, out: proc.stdout ?? '', err: (proc.stderr ?? '').trim() };
}

/**
 * Diff options that keep a reviewed repository from running code.
 *
 * `.gitattributes` can route a path through a textconv or an external diff
 * command, which git would then execute while we are only trying to read a
 * patch. Both are refused. `--find-renames` is what turns a delete-plus-add
 * pair into one reviewable rename.
 */
const SAFE_DIFF = ['--no-ext-diff', '--no-textconv', '--no-color', '--find-renames'];

/**
 * The branch this work would merge into.
 *
 * origin/HEAD is the honest answer when it exists — it is what the remote says
 * its default branch is. The rest is a guess, so the guess is narrow and its
 * failure is a clear message rather than an empty diff.
 */
export function defaultBase(root: string): string {
  const symbolic = git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (symbolic.ok && symbolic.out.trim()) return symbolic.out.trim();

  for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
    if (git(root, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]).ok) return candidate;
  }
  throw new Error(
    'Could not determine a base branch (no origin/HEAD, main or master). Pass --base explicitly.',
  );
}

/** What is in the working tree but not yet in a commit. */
export function workingState(root: string): WorkingState {
  const staged: string[] = [];
  const unstaged: string[] = [];
  const untracked: string[] = [];

  // -z keeps paths with spaces or quotes intact, which the porcelain format
  // would otherwise escape and we would have to unescape.
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const fields = status.out.split('\0').filter(Boolean);

  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i]!;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (code === '??') {
      untracked.push(path);
      continue;
    }
    // A rename entry is followed by its source path as a separate field.
    if (code[0] === 'R' || code[0] === 'C') i++;
    if (code[0] !== ' ' && code[0] !== '?') staged.push(path);
    if (code[1] !== ' ' && code[1] !== '?') unstaged.push(path);
  }

  return {
    staged,
    unstaged,
    untracked,
    get clean() {
      return this.staged.length === 0 && this.unstaged.length === 0 && this.untracked.length === 0;
    },
  };
}

/**
 * Splits a raw diff into one section per file, so binary files can be spotted.
 *
 * parse-diff reports a binary file as a file with no hunks, which is also what
 * an empty new file looks like. The raw text distinguishes them, and the
 * sections come back in the same order parse-diff returns files.
 */
function fileSections(raw: string): string[] {
  return raw
    .split(/^diff --git /m)
    .slice(1)
    .map((section) => `diff --git ${section}`);
}

function toHunks(file: parseDiff.File): Hunk[] {
  return file.chunks.map((chunk) => ({
    header: chunk.content,
    oldStart: chunk.oldStart,
    oldLines: chunk.oldLines,
    newStart: chunk.newStart,
    newLines: chunk.newLines,
    addedLines: chunk.changes.filter((c): c is parseDiff.AddChange => c.type === 'add').map((c) => c.ln),
    text: [chunk.content, ...chunk.changes.map((c) => c.content)].join('\n'),
  }));
}

function toChangedFile(file: parseDiff.File, section: string | undefined): ChangedFile {
  const from = file.from && file.from !== '/dev/null' ? file.from : null;
  const to = file.to && file.to !== '/dev/null' ? file.to : null;

  const status: FileStatus = file.new
    ? 'added'
    : file.deleted
      ? 'deleted'
      : from && to && from !== to
        ? 'renamed'
        : 'modified';

  return {
    path: to ?? from ?? '',
    previousPath: status === 'renamed' ? from : null,
    status,
    additions: file.additions,
    deletions: file.deletions,
    binary: section ? /^Binary files |^GIT binary patch/m.test(section) : false,
    hunks: toHunks(file),
  };
}

/**
 * Renders an untracked file as an addition.
 *
 * `--no-index` makes git diff two paths it does not track; against /dev/null
 * that yields exactly the patch an added file would have. It exits 1 when the
 * files differ, which is the normal outcome here rather than a failure.
 */
function untrackedFiles(root: string, paths: string[], context: string[]): ChangedFile[] {
  const out: ChangedFile[] = [];
  for (const path of paths) {
    const proc = spawnSync(
      'git',
      ['diff', ...SAFE_DIFF, ...context, '--no-index', '--', '/dev/null', path],
      { cwd: root, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 },
    );
    const raw = proc.stdout ?? '';
    if (!raw.trim()) continue;
    const sections = fileSections(raw);
    for (const [i, file] of parseDiff(raw).entries()) {
      const changed = toChangedFile(file, sections[i]);
      // --no-index reports the path as given; keep it repo-relative and say
      // plainly that this file is new rather than inferring it from /dev/null.
      out.push({ ...changed, path, previousPath: null, status: 'added' });
    }
  }
  return out;
}

/**
 * Resolves a ref to the commit it names, or explains why it cannot.
 *
 * Exported because the workspace has to be checked out at the same commit the
 * diff is taken against, and it is built before `collectDiff` runs — so the
 * resolution happens once, here, rather than twice with a chance of differing.
 */
export function resolveCommit(root: string, ref: string, label: string): string {
  const rev = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (!rev.ok || !rev.out.trim()) {
    throw new Error(`${label} is not a commit in this repository: ${ref}`);
  }
  return rev.out.trim();
}

/**
 * Whether `ancestor` is `descendant` or one of its ancestors.
 *
 * False, not an error, when either commit is missing from this repository: a
 * commit that cannot be found cannot be shown to come first.
 */
export function isAncestor(root: string, ancestor: string, descendant: string): boolean {
  return git(root, ['merge-base', '--is-ancestor', ancestor, descendant]).ok;
}

/**
 * The commit the last review saw, with what the base has brought in since
 * merged into it.
 *
 * Diffed against the head, this is what the author changed after that review
 * and nothing the base brought: a merge of the base into the branch, or a
 * rebase onto it, would otherwise show every commit that landed on the base as
 * a change to review. The merge is done in memory and only writes a tree
 * object, so neither the checkout nor any ref moves.
 *
 * A file the merge conflicts on is named rather than failing the whole
 * baseline. The author resolved it, and which resolution the tree in between
 * should hold has no right answer, so that file alone is shown as it was
 * before anything since — the same as on a first review. One changelog both
 * sides added a line to should not send twenty-four other files back too.
 */
interface Baseline {
  tree: string;
  conflicted: string[];
}

function baselineTree(root: string, since: string, mergeBase: string): Baseline {
  const merged = git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', since, mergeBase]);
  // Exit 1 is a merge with conflicts, and still writes a tree. Anything else
  // is git failing, an old one without `--write-tree` included.
  const [tree, ...conflicted] = merged.out.split('\0').filter(Boolean);
  if (!tree || (!merged.ok && conflicted.length === 0)) {
    throw new Error(`could not merge the base into the last reviewed commit: ${merged.err || 'git failed'}`);
  }
  return { tree, conflicted };
}

/**
 * The diff from a baseline to the head, with each file it conflicted on taken
 * from the merge base instead — that file's whole change on the branch.
 */
function diffFromBaseline(root: string, baseline: Baseline, mergeBase: string, to: string[], context: string[]) {
  const diff = (from: string, paths: string[]) =>
    git(root, ['diff', ...SAFE_DIFF, ...context, from, ...to, '--', ...paths]);
  if (baseline.conflicted.length === 0) return diff(baseline.tree, []);

  const rest = diff(baseline.tree, ['.', ...baseline.conflicted.map((path) => `:(exclude,literal)${path}`)]);
  const conflicted = diff(mergeBase, baseline.conflicted.map((path) => `:(literal)${path}`));
  if (!rest.ok) return rest;
  if (!conflicted.ok) return conflicted;
  return { ok: true, out: rest.out + conflicted.out, err: '' };
}

export interface DiffRequest {
  /** Repository to read. Usually a workspace root, not the user's checkout. */
  root: string;
  /** Ref to compare against. Defaults to the repository's default branch. */
  base?: string;
  /** Commit to review. Defaults to HEAD; ignored when reviewing the tree. */
  head?: string;
  /** Review the working tree, uncommitted changes included. */
  includeUncommitted?: boolean;
  /** Lines of context per hunk. */
  context?: number;
  /**
   * Diff from this commit instead of the merge base.
   *
   * A tree-to-tree comparison, so it does not need to be an ancestor of the
   * head: an amended or force-pushed branch still shows what differs.
   */
  since?: string;
  /**
   * The merge base the review at `since` was taken against.
   *
   * When the base has moved on since then, the diff is taken from `since` with
   * the base's new commits merged in, so they are not shown as changes.
   */
  sinceMergeBase?: string;
}

/**
 * Collects the changes to review.
 *
 * The comparison is three-dot — against the merge base, not the tip of the base
 * branch — so commits that landed on the base after this branch left it are not
 * attributed to it. That is the same thing GitHub renders on a pull request, so
 * a local review and a PR review are looking at the same set of changes.
 */
export function collectDiff(req: DiffRequest): Diff {
  const { root } = req;
  const base = req.base ?? defaultBase(root);

  const baseSha = resolveCommit(root, base, 'Base');

  const head = req.head ?? 'HEAD';
  const headSha = resolveCommit(root, head, 'Head');

  const merged = git(root, ['merge-base', baseSha, headSha]);
  if (!merged.ok || !merged.out.trim()) {
    throw new Error(`${base} and ${head} share no history, so there is nothing to compare.`);
  }
  const mergeBase = merged.out.trim();

  const since = req.since ? resolveCommit(root, req.since, 'The last reviewed commit') : undefined;
  const baseline =
    since && req.sinceMergeBase && req.sinceMergeBase !== mergeBase ? baselineTree(root, since, mergeBase) : undefined;

  const context = ['-U' + String(req.context ?? 3)];
  const to = req.includeUncommitted ? [] : [headSha];
  // Against the merge base in both modes. With a commit head that is the
  // three-dot comparison; with the working tree it is the same question asked
  // of uncommitted work, and `git diff <commit>` compares the tree to it.
  // With `since`, the same two modes, from that commit — or, when the base has
  // moved, from that commit with the base merged in.
  const raw = baseline
    ? diffFromBaseline(root, baseline, mergeBase, to, context)
    : since
      ? git(root, ['diff', ...SAFE_DIFF, ...context, since, ...to])
      : req.includeUncommitted
        ? git(root, ['diff', ...SAFE_DIFF, ...context, mergeBase])
        : git(root, ['diff', ...SAFE_DIFF, ...context, '--merge-base', baseSha, headSha]);

  if (!raw.ok) throw new Error(`Could not read the diff: ${raw.err || 'git failed'}`);

  const sections = fileSections(raw.out);
  const files = parseDiff(raw.out).map((file, i) => toChangedFile(file, sections[i]));

  // `git diff <commit>` never shows untracked files, and a brand-new file is
  // the most review-worthy thing in uncommitted work. Omitting them silently
  // would mean reporting full coverage of a change we had not read.
  if (req.includeUncommitted) {
    files.push(...untrackedFiles(root, workingState(root).untracked, context));
  }

  return {
    base,
    baseSha,
    headSha: req.includeUncommitted ? null : headSha,
    mergeBase,
    uncommitted: Boolean(req.includeUncommitted),
    ...(since && { since }),
    files,
  };
}
