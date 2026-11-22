// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from 'crypto';
import { existsSync, rmSync } from 'fs';
import { basename, join } from 'path';
import { spawnSync } from 'child_process';
import { paths, ensureDir } from './paths.js';
import type { Target } from './target.js';

/**
 * Where the code under review is read from.
 *
 * `worktree` is the default because isolation turned out to be nearly free:
 * measured on a real repository, `git worktree add` costs 48ms and 1.0MB, and
 * leaves your branch, index and working tree untouched. Reviewing in place
 * would mean the tree can change underneath the review — you edit a file
 * halfway through and the findings describe a commit that never existed.
 */
export type WorkspaceMode = 'worktree' | 'in-place';

export interface Workspace {
  mode: WorkspaceMode;
  /** Where tools are rooted for this review. */
  root: string;
  /** The commit under review. Null when reviewing an uncommitted tree. */
  sha: string | null;
  /** Why this mode was chosen, for `--dry-run` and for diagnosing surprises. */
  reason: string;
  /** Submodule paths declared by the tree. See the note on checkout below. */
  submodules: string[];
  /** Removes only what this call created. Safe to call more than once. */
  cleanup(): void;
}

export interface WorkspaceRequest {
  target: Target;
  /** Commit to review at. Defaults to the target's HEAD. */
  sha?: string | null;
  /** Review the working tree as it stands, uncommitted changes included. */
  includeUncommitted?: boolean;
  /** Override the choice below. */
  mode?: WorkspaceMode;
}

function git(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const proc = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  return { ok: proc.status === 0, out: (proc.stdout ?? '').trim(), err: (proc.stderr ?? '').trim() };
}

/** True on a CI runner whose checkout is already a disposable copy of the repo. */
function isDisposableCheckout(): boolean {
  return process.env.GITHUB_ACTIONS === 'true' || process.env.CI === 'true';
}

function chooseMode(req: WorkspaceRequest, sha: string | null): { mode: WorkspaceMode; reason: string } {
  if (req.mode) return { mode: req.mode, reason: 'requested explicitly' };
  // Uncommitted work is not in the object store, so there is nothing for a
  // worktree to check out. Reviewing it means reviewing the tree in place.
  if (req.includeUncommitted) return { mode: 'in-place', reason: 'reviewing uncommitted changes' };
  if (isDisposableCheckout()) return { mode: 'in-place', reason: 'CI checkout is already an isolated copy' };
  if (!sha) return { mode: 'in-place', reason: 'no commit to check out' };
  return { mode: 'worktree', reason: 'detached checkout at the reviewed commit' };
}

/**
 * Paths are keyed by target and commit so two runs cannot collide, and a rerun
 * of the same review finds the tree it already made.
 */
function workspacePath(target: Target, sha: string): string {
  const digest = createHash('sha256').update(target.root).digest('hex').slice(0, 8);
  return join(paths.workspaces(), `${basename(target.root)}-${digest}-${sha.slice(0, 12)}`);
}

/**
 * Submodules are declared in the tree but not populated by `worktree add`.
 *
 * Nimbus does not initialise them: that means network access and arbitrary
 * checkout hooks for code it only intends to read. They are reported instead,
 * so a diff that reaches inside one is explained rather than silently reviewed
 * against an empty directory.
 */
function detectSubmodules(root: string): string[] {
  if (!existsSync(join(root, '.gitmodules'))) return [];
  const listed = git(root, ['config', '-f', '.gitmodules', '--get-regexp', 'path']);
  if (!listed.ok) return [];
  return listed.out
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(line.indexOf(' ') + 1).trim())
    .filter(Boolean);
}

/**
 * Prepares the tree a review reads from.
 *
 * Worktrees attach to commits, never to branches. `git worktree add <path>
 * main` fails outright while main is checked out — which is the common case,
 * since you are usually sitting on the branch you want reviewed. Resolving to a
 * SHA and checking out detached claims no branch, so nothing can collide; two
 * detached worktrees at the same commit coexist happily.
 *
 * It is also the semantically correct model. A review is of a commit, not a
 * branch: a branch is a moving pointer, and pinning the SHA is what lets a
 * finding be fingerprinted against an immutable tree and reproduced later.
 */
export function createWorkspace(req: WorkspaceRequest): Workspace {
  const target = req.target;
  const sha = req.sha !== undefined ? req.sha : target.head;
  const { mode, reason } = chooseMode(req, sha);

  if (mode === 'in-place') {
    return {
      mode,
      root: target.root,
      sha,
      reason,
      submodules: detectSubmodules(target.root),
      cleanup: () => {},
    };
  }

  // Unreachable via chooseMode, but createWorkspace is exported and a caller
  // can force the mode; failing here beats `git worktree add --detach null`.
  if (!sha) throw new Error('A worktree needs a commit to check out; none was resolved.');

  ensureDir(paths.workspaces());
  const path = workspacePath(target, sha);

  // Defensive: a workspace deleted by hand leaves a stale registration that
  // makes `worktree add` refuse the path it no longer occupies.
  git(target.root, ['worktree', 'prune']);

  // A tree already at this path is at this commit, by construction of the key.
  // Reuse it and, below, decline to remove what this call did not create —
  // otherwise a concurrent review of the same commit gets its tree deleted
  // mid-read.
  const reused = existsSync(path);
  if (!reused) {
    const added = git(target.root, ['worktree', 'add', '--detach', path, sha]);
    if (!added.ok) {
      throw new Error(`Could not create a worktree at ${path}: ${added.err || 'git failed'}`);
    }
  }

  let cleaned = false;
  return {
    mode,
    root: path,
    sha,
    reason: reused ? 'reusing the worktree already at this commit' : reason,
    submodules: detectSubmodules(path),
    cleanup: () => {
      if (cleaned || reused) return;
      cleaned = true;
      const removed = git(target.root, ['worktree', 'remove', '--force', path]);
      if (!removed.ok && existsSync(path)) {
        // A worktree git will not release is still just a directory of files we
        // put there. Remove it and let prune reconcile the registration.
        rmSync(path, { recursive: true, force: true });
      }
      git(target.root, ['worktree', 'prune']);
    },
  };
}
