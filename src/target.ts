// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { existsSync } from 'fs';
import { createHash } from 'crypto';
import { spawnSync } from 'child_process';
import { basename, resolve } from 'path';

/**
 * The repository under review, resolved once per run.
 *
 * Every path nimbus touches is anchored here rather than to the process's
 * working directory. The two are usually the same, but not when the agent is
 * pointed at a checkout it did not start in — `--repo`, or the disposable
 * worktrees the workspace manager creates — and a reviewer that quietly reads
 * from wherever it happens to be standing is a reviewer that reports on the
 * wrong code.
 */
/**
 * A repository's local identity: its name, and a hash of where it is.
 *
 * Used by everything that has to recognise this repository on a later run —
 * stored reviews, and the memory scope a convention is remembered under. The
 * hash is of the absolute path because two checkouts of one project share a
 * basename and are not the same target; the name is there so a human reading a
 * directory listing or a memory id can tell which repository it is.
 *
 * Local, and only local. A PR target wants the remote's `owner/repo`, and that
 * identity arrives with the GitHub work rather than being guessed at here.
 */
export function repoSlug(root: string): string {
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 8);
  return `${basename(root) || 'repo'}-${hash}`;
}

export interface Target {
  /** Absolute path to the working tree root. Tools are confined to it. */
  root: string;
  /** This tree's git directory. Inside a worktree, a subdirectory of commonDir. */
  gitDir: string;
  /** The shared directory holding objects and refs for every linked worktree. */
  commonDir: string;
  /** True when root is a linked worktree rather than the main working tree. */
  isWorktree: boolean;
  /** Resolved HEAD. Null in a repository with no commits yet. */
  head: string | null;
  /** Current branch, or null when HEAD is detached. */
  branch: string | null;
}

function git(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const proc = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  return {
    ok: proc.status === 0,
    out: (proc.stdout ?? '').trim(),
    err: (proc.stderr ?? '').trim(),
  };
}

/**
 * The root of the repository at `repo`, else the working directory's — or
 * undefined outside one.
 *
 * For reading the repository's shared config, which is optional: a command
 * run outside a repository has none, and that is not an error here. The
 * command that needs a repository says so itself, through `resolveTarget`.
 */
export function repoRootOf(repo?: string): string | undefined {
  const start = repo ? resolve(repo) : process.cwd();
  if (!existsSync(start)) return undefined;
  const top = git(start, ['rev-parse', '--show-toplevel']);
  return top.ok && top.out ? top.out : undefined;
}

/**
 * Resolves the review target from an explicit path, else the working directory.
 *
 * Worktree-aware in both directions: `--show-toplevel` inside a linked worktree
 * returns that worktree's root rather than the main checkout, which is what we
 * want to review, while `--git-common-dir` still points at the shared object
 * store the base commit has to be read from.
 */
export function resolveTarget(opts?: { repo?: string }): Target {
  const start = opts?.repo ? resolve(opts.repo) : process.cwd();

  if (!existsSync(start)) {
    throw new Error(`No such directory: ${start}`);
  }

  const top = git(start, ['rev-parse', '--show-toplevel']);
  if (!top.ok) {
    // `git` speaks clearly about both "not a repository" and a bare one; its
    // wording beats anything we would invent, so pass it through.
    const detail = top.err.replace(/^fatal:\s*/i, '');
    throw new Error(`Not a git repository: ${start}${detail ? ` (${detail})` : ''}`);
  }
  const root = top.out;

  const gitDir = git(root, ['rev-parse', '--absolute-git-dir']).out;
  // --git-common-dir answers relatively in some git versions; resolve against
  // the tree root so the comparison below is between two absolute paths.
  const commonDir = resolve(root, git(root, ['rev-parse', '--git-common-dir']).out);

  const head = git(root, ['rev-parse', 'HEAD']);
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);

  return {
    root,
    gitDir,
    commonDir,
    isWorktree: gitDir !== commonDir,
    // An unborn HEAD is not an error here: a repository with no commits is a
    // valid target to resolve and a useless one to review, and the second of
    // those is a better message from the code that actually needs a diff.
    head: head.ok ? head.out : null,
    branch: branch.ok && branch.out !== 'HEAD' ? branch.out : null,
  };
}
