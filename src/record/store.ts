// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { existsSync, readdirSync, statSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { ensureDir, paths } from '../paths.js';
import { repoSlug } from '../target.js';
import type { ReviewRecord } from './review-record.js';
import { StoredReview } from './stored-review.js';

/**
 * Where reviews are kept, and how one is found again.
 *
 * Under `~/.nimbus` and deliberately not under the cache. `paths.repos()` and
 * the workspaces beside it are documented as safe to delete at any time —
 * which is true of a clone and false of the record a correction is keyed to.
 */
export class ReviewStore {
  constructor(private readonly _dir: string = paths.reviews()) {}

  /** The root of every repository's reviews. */
  get dir(): string {
    return this._dir;
  }

  /**
   * One directory per repository, named so a human browsing can tell which.
   *
   * The same identity memory scopes a convention under — one rule, in
   * `target.ts`, so a review and a memory about a repository cannot disagree
   * about which repository they mean.
   */
  static slug(target: string): string {
    return repoSlug(target);
  }

  dirFor(target: string): string {
    return join(this._dir, ReviewStore.slug(target));
  }

  /**
   * Writes a review and returns the path it landed at.
   *
   * Refuses to overwrite. Two ids colliding takes two runs in the same
   * millisecond drawing the same suffix, so this should never fire — and if it
   * does, failing loudly beats writing a record whose name belongs to another
   * review. The caller treats that as a lost record, not a lost review.
   */
  save(record: ReviewRecord): string {
    const json = record.toJSON();
    const dir = ensureDir(this.dirFor(json.repo.target));
    const path = join(dir, `${json.id}.json`);
    if (existsSync(path)) throw new Error(`a review is already stored at ${path}`);
    writeFileSync(path, JSON.stringify(json, null, 2) + '\n');
    return path;
  }

  /** Ids for one repository, oldest first — the timestamped names sort. */
  ids(target: string): string[] {
    return this._idsIn(this.dirFor(target));
  }

  /**
   * The most recent review of a repository, or of one branch of it.
   *
   * By id rather than by mtime: the id is when the run started, and that is
   * the order reconciliation means by "the last review". A file touched since
   * is still the review it was.
   *
   * A branch narrows it, because reconciling one branch's findings against
   * another's would report fixes that are only a different change. Narrowed, it
   * reads records newest-first until one matches rather than loading them all.
   *
   * A record this build cannot read — truncated, hand-edited, a later version —
   * is skipped rather than ending the scan. It costs the scan one candidate;
   * throwing would hide a usable record one slot older behind it.
   */
  latest(target: string, branch?: string): StoredReview | undefined {
    for (const review of this.history(target, branch)) return review;
    return undefined;
  }

  /**
   * Every review of a repository, or of one branch of it, newest first.
   *
   * Lazy, so a caller that stops at the first one it can use reads only up to
   * it. Unreadable records are skipped, as `latest` skips them.
   */
  *history(target: string, branch?: string): Generator<StoredReview> {
    const dir = this.dirFor(target);
    for (const id of this.ids(target).reverse()) {
      let review: StoredReview;
      try {
        review = StoredReview.read(join(dir, `${id}.json`));
      } catch {
        continue;
      }
      if (branch === undefined || review.repo.branch === branch) yield review;
    }
  }

  /**
   * Resolves a reference to a review: a path, or an id.
   *
   * An id is looked up in the repository's own directory when a target is
   * known, and otherwise across every repository's — a review's id is what the
   * report printed, and someone holding one should not have to know which
   * checkout produced it.
   */
  load(ref: string, target?: string): StoredReview {
    if (ref.endsWith('.json') && existsSync(ref)) return StoredReview.read(ref);

    if (target) {
      const path = join(this.dirFor(target), `${ref}.json`);
      if (existsSync(path)) return StoredReview.read(path);
      throw new Error(`No review ${ref} for ${target}`);
    }

    for (const dir of this._repoDirs()) {
      const path = join(dir, `${ref}.json`);
      if (existsSync(path)) return StoredReview.read(path);
    }
    throw new Error(`No review ${ref} in ${this._dir}`);
  }

  /**
   * The review a command means: the one it was given, or the last of this branch.
   *
   * The last of this branch because that is the one whose report is on the
   * screen. A detached HEAD has no branch to narrow by, and the most recent
   * review of *some* branch would be the wrong one silently, so it is refused
   * and naming the review is the way through. `answer` and `show` both ask
   * this, and one rule is what lets a number read off one land on the same
   * finding in the other. They name a review differently (`show` takes it as a
   * positional, `answer` as `--review <id>`), so `how` is the caller's own
   * phrase for it, and a refusal tells the user what to type.
   */
  pick(target: string, branch: string | null, ref?: string, how = 'by its id'): StoredReview {
    if (ref) return this.load(ref, target);

    if (!branch) {
      throw new Error(`HEAD is detached, so there is no branch whose last review this is about. Name one ${how}.`);
    }
    const latest = this.latest(target, branch);
    if (!latest) throw new Error(`No stored review of ${branch}. Run a review first, or name one ${how}.`);
    return latest;
  }

  private _repoDirs(): string[] {
    if (!existsSync(this._dir)) return [];
    return readdirSync(this._dir)
      .map((name) => join(this._dir, name))
      .filter((path) => statSync(path).isDirectory());
  }

  private _idsIn(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => basename(f, '.json'))
      .sort();
  }
}
