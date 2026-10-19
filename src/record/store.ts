import { createHash } from 'crypto';
import { existsSync, readdirSync, statSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { ensureDir, paths } from '../paths.js';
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
   * The hash is of the absolute path because two checkouts of the same project
   * share a basename and are not the same target — reconciling a review of one
   * against the other would report fixes that never happened. A path is a local
   * identity and nothing more; a PR target wants the remote's name, and that is
   * P4's problem rather than a reason to delay this.
   */
  static slug(target: string): string {
    const hash = createHash('sha256').update(target).digest('hex').slice(0, 8);
    return `${basename(target) || 'repo'}-${hash}`;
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
   */
  latest(target: string, branch?: string): StoredReview | undefined {
    const dir = this.dirFor(target);
    for (const id of this.ids(target).reverse()) {
      const review = StoredReview.read(join(dir, `${id}.json`));
      if (branch === undefined || review.repo.branch === branch) return review;
    }
    return undefined;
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
