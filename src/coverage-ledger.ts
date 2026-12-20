// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Which changed files the reviewer actually opened.
 *
 * One loop reading what it chooses is cheaper and reasons across files, but it
 * gives up the guarantee that every changed file was looked at. This is the
 * accounting taken in exchange: a number printed beside the review, rather than
 * a promise nobody can check. A run that read four of forty files and said
 * nothing is not a clean review, and without this it would read like one.
 */
export class CoverageLedger {
  private readonly _changed: Set<string>;
  private readonly _opened = new Set<string>();

  /**
   * `sinceLastReview` says the changed files are those since the last review,
   * not the whole branch. Said in the line rather than left implied: "3 of 3"
   * on a fifty-file branch reads as a thorough review of all of it.
   */
  constructor(
    changed: readonly string[],
    private readonly _sinceLastReview = false,
  ) {
    this._changed = new Set(changed);
  }

  /** Records a path the reviewer asked for. Paths it invented are ignored. */
  record(path: string | undefined): void {
    if (!path) return;
    const normalised = path.replace(/^\.\//, '');
    if (this._changed.has(normalised)) this._opened.add(normalised);
  }

  get opened(): string[] {
    return [...this._opened].sort();
  }

  get unopened(): string[] {
    return [...this._changed].filter((p) => !this._opened.has(p)).sort();
  }

  get changedCount(): number {
    return this._changed.size;
  }

  /** Whether the changed files are those since the last review, not the whole branch. */
  get sinceLastReview(): boolean {
    return this._sinceLastReview;
  }

  /** Nothing changed is full coverage, not a division by zero. */
  get ratio(): number {
    return this._changed.size === 0 ? 1 : this._opened.size / this._changed.size;
  }

  /** How much was read, without naming any file: `read 3 of 5 changed files`. */
  summary(): string {
    if (this._changed.size === 0) return 'no changed files';
    const files = this._sinceLastReview ? 'files changed since the last review' : 'changed files';
    return `read ${this._opened.size} of ${this._changed.size} ${files}`;
  }

  /** The summary, and the files left unread: `read 3 of 5 changed files · unread: a.ts, b.ts`. */
  describe(): string {
    const unopened = this.unopened;
    if (unopened.length === 0) return this.summary();
    return `${this.summary()} · unread: ${unopened.join(', ')}`;
  }
}
