// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from 'crypto';
import type { Correction, CorrectionLabel } from '../corrections/index.js';
import type { StoredReview } from '../record/index.js';
import type { ExportedRulingJson } from './schema.js';

/**
 * One ruling, joined to the finding it is about, as an export carries it.
 *
 * Built with the code in it, always. Whether the code is written is decided
 * when it is written, so one list of rulings can be shown both ways.
 *
 * What it never holds: who ruled (`by` is a login name), the branch, and the
 * repository's path. A tester should not have to edit those out.
 */
export class ExportedRuling {
  private constructor(private readonly _data: ExportedRulingJson) {}

  /**
   * A ruling, with the finding read from the review it was made against.
   *
   * The review is looked up by the caller. When it is missing, or the finding
   * is not in it, the ledger's own copy of the finding is used. That copy has
   * no confidence and no body, so those come out null, and `found` says so.
   */
  static of(correction: Correction, review?: StoredReview): ExportedRuling {
    const finding = review?.findings().find((one) => one.id === correction.fingerprint);
    const ruling = {
      label: correction.label,
      reason: correction.reason ?? null,
      at: correction.at,
    };

    if (!review || !finding) {
      const copy = correction.finding;
      return new ExportedRuling({
        fingerprint: correction.fingerprint,
        repo: ExportedRuling.repoOf(correction.target),
        ruling,
        finding: {
          title: copy.title,
          severity: copy.severity,
          confidence: null,
          category: copy.category,
          code: { path: copy.path, line: copy.line, body: null, evidence: null, suggestion: null },
        },
        review: {
          id: correction.review,
          weigh: ExportedRuling._text(review?.run.weigh),
          model: ExportedRuling._text(review?.run.model),
          found: false,
        },
      });
    }

    return new ExportedRuling({
      fingerprint: correction.fingerprint,
      repo: ExportedRuling.repoOf(correction.target),
      ruling,
      finding: {
        title: finding.title,
        severity: finding.severity,
        confidence: finding.confidence,
        category: finding.category,
        code: {
          path: finding.path,
          line: finding.line,
          body: finding.body,
          evidence: [...finding.evidence],
          suggestion: finding.suggestion ?? null,
        },
      },
      review: {
        id: correction.review,
        weigh: ExportedRuling._text(review.run.weigh),
        model: ExportedRuling._text(review.run.model),
        found: true,
      },
    });
  }

  /** An entry read back from a file. */
  static from(data: ExportedRulingJson): ExportedRuling {
    return new ExportedRuling(data);
  }

  /**
   * The repository, as a short hash of its path.
   *
   * Groups entries from one repository without naming it. A hash of a path
   * can be confirmed by someone who guesses the exact path, so this hides the
   * name from a reader, not from a determined guesser.
   */
  static repoOf(target: string): string {
    return createHash('sha256').update(target).digest('hex').slice(0, 12);
  }

  get fingerprint(): string {
    return this._data.fingerprint;
  }

  get repo(): string {
    return this._data.repo;
  }

  get label(): CorrectionLabel {
    return this._data.ruling.label;
  }

  get found(): boolean {
    return this._data.review.found;
  }

  /** The entry as written, with or without the code. */
  toJSON(withCode: boolean): ExportedRulingJson {
    const { code, ...finding } = this._data.finding;
    return {
      ...this._data,
      finding: withCode && code ? { ...finding, code } : finding,
    };
  }

  /** A field of the run block, when it holds text. The block is not validated. */
  private static _text(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
  }
}
