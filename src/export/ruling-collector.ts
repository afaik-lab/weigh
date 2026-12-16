// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Correction, Corrections } from '../corrections/index.js';
import type { ReviewStore, StoredReview } from '../record/index.js';
import { ExportedRuling } from './exported-ruling.js';

/**
 * Reads the ledger and the stored reviews, and joins each ruling to its finding.
 *
 * One entry per finding: the latest ruling on it, on any branch. Ruling again
 * is how someone changes their mind, so the earlier answer is not a label.
 * Branch does not narrow it, unlike `Corrections.inForce`: a `confirmed` on
 * one branch is as good a label as one on another.
 *
 * A review that cannot be read does not stop the export. Its rulings are
 * written from the ledger's copy of the finding, and `notes` says which
 * reviews were missing and why. Leaving them out would bias the golden set
 * toward rulings on recent reviews.
 */
export class RulingCollector {
  /** Each review read once, or the reason it could not be. Keyed by repository and id. */
  private readonly _reviews = new Map<string, StoredReview | Error>();

  constructor(
    private readonly _ledger: Corrections,
    private readonly _store: ReviewStore,
  ) {}

  /** The rulings on one repository. */
  of(target: string): ExportedRuling[] {
    return this._export(this._ledger.all(target));
  }

  /** The rulings on every repository with a ledger. */
  everywhere(): ExportedRuling[] {
    return this._export(this._ledger.everywhere());
  }

  /**
   * The reviews that could not be read, one line each.
   *
   * For the tester, on stderr. Only reviews a ruling was joined against are
   * listed, so it is empty until `of` or `everywhere` has run.
   */
  notes(): string[] {
    const notes: string[] = [];
    for (const [key, review] of this._reviews) {
      if (review instanceof Error) notes.push(`review ${key.split('\n')[1]}: ${review.message}`);
    }
    return notes;
  }

  private _export(corrections: readonly Correction[]): ExportedRuling[] {
    return RulingCollector._latest(corrections).map((correction) =>
      ExportedRuling.of(correction, this._review(correction)),
    );
  }

  private _review(correction: Correction): StoredReview | undefined {
    const key = `${correction.target}\n${correction.review}`;
    if (!this._reviews.has(key)) {
      let review: StoredReview | Error;
      try {
        review = this._store.load(correction.review, correction.target);
      } catch (err: any) {
        review = err instanceof Error ? err : new Error(String(err));
      }
      this._reviews.set(key, review);
    }
    const review = this._reviews.get(key);
    return review instanceof Error ? undefined : review;
  }

  /**
   * The latest ruling per finding per repository, oldest first.
   *
   * Keyed on the repository too. The same code checked out at two paths gives
   * the same fingerprint in two ledgers, and each is its own ruling.
   */
  private static _latest(corrections: readonly Correction[]): Correction[] {
    const latest = new Map<string, Correction>();
    for (const correction of corrections) {
      const key = `${correction.target}\n${correction.fingerprint}`;
      const held = latest.get(key);
      if (!held || held.at <= correction.at) latest.set(key, correction);
    }
    return [...latest.values()].sort((a, b) => a.at.localeCompare(b.at));
  }
}
