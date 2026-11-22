// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { spawnSync } from 'child_process';
import type { Claim } from './claim.js';

/** Why a claim is worth reading again. */
export type StaleReason = 'changed' | 'unstamped' | 'unknown-commit';

/** One claim that may no longer hold, and why. */
export interface StaleClaim {
  claim: Claim;
  reason: StaleReason;
  /** The cited files that changed since the claim was last known to hold. */
  changed: string[];
}

/**
 * Which claims cite code that changed since they were last known to hold.
 *
 * A refresh cannot re-read every claim once a repository holds hundreds, and
 * most of them cite files nobody touched. This narrows it to the ones whose
 * evidence moved, by asking git, so the model reads only those.
 *
 * One `git diff` per distinct commit rather than one per claim. A priming run
 * stamps every claim it writes with the same commit, so a store of a thousand
 * claims written in five runs costs five diffs.
 *
 * The diff is from that commit to HEAD, commit to commit, because a stamp
 * can only name a commit: a claim confirmed over uncommitted edits would
 * name code nobody read. `uncommitted()` is how `context confirm` refuses
 * those. Renames are off, so a cited file that was moved away shows up under
 * the name the claim cites rather than only under its new one.
 *
 * What this cannot see: a claim that went wrong while its own files stayed the
 * same, such as a convention that new code elsewhere stopped following.
 * Reviews catch those, when a finding contradicts the claim and someone rules
 * on it.
 */
export class Staleness {
  /** Files changed since each commit; null for a commit git does not know. */
  private readonly _changes = new Map<string, ReadonlySet<string> | null>();

  constructor(private readonly _root: string) {}

  /** The claims worth reading again, in the order given. */
  check(claims: readonly Claim[]): StaleClaim[] {
    const stale: StaleClaim[] = [];
    for (const claim of claims) {
      const commit = claim.knownAt;
      if (!commit) {
        stale.push({ claim, reason: 'unstamped', changed: [] });
        continue;
      }
      const changes = this._changedSince(commit);
      if (!changes) {
        stale.push({ claim, reason: 'unknown-commit', changed: [] });
        continue;
      }
      const changed = claim.cites.filter((path) => changes.has(path));
      if (changed.length) stale.push({ claim, reason: 'changed', changed });
    }
    return stale;
  }

  /** One line saying why, for the text listing. */
  static describe(stale: StaleClaim): string {
    switch (stale.reason) {
      case 'changed':
        return `changed since ${stale.claim.knownAt!.slice(0, 7)}: ${stale.changed.join(', ')}`;
      case 'unstamped':
        return 'no commit recorded, so nothing says when it last held';
      case 'unknown-commit':
        return `commit ${stale.claim.knownAt!.slice(0, 7)} is not in this repository (rewritten or not fetched)`;
    }
  }

  /** Tracked files whose working copy differs from HEAD, staged or not. */
  uncommitted(): ReadonlySet<string> {
    const diff = this._git(['diff', ...Staleness._NAMES, 'HEAD', '--']);
    return new Set(diff.ok ? diff.out.split('\n').filter(Boolean) : []);
  }

  private static readonly _NAMES = ['--name-only', '--no-renames', '--no-ext-diff', '--no-textconv'];

  private _changedSince(commit: string): ReadonlySet<string> | null {
    if (this._changes.has(commit)) return this._changes.get(commit)!;
    const known = this._git(['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]);
    const diff = known.ok ? this._git(['diff', ...Staleness._NAMES, commit, 'HEAD', '--']) : undefined;
    const changes = diff?.ok ? new Set(diff.out.split('\n').filter(Boolean)) : null;
    this._changes.set(commit, changes);
    return changes;
  }

  private _git(args: string[]): { ok: boolean; out: string } {
    const proc = spawnSync('git', args, { cwd: this._root, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });
    return { ok: proc.status === 0, out: (proc.stdout ?? '').trim() };
  }
}
