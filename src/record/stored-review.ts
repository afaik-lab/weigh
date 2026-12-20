// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readFileSync } from 'fs';
import { CodeAnchor, Finding, Suppression, Verdict } from '../findings.js';
import { RECORD_VERSION, reviewRecordSchema, type ReviewRecordJson } from './schema.js';

/** The path of a review parsed from text rather than read from a file. */
const IN_MEMORY = '<memory>';

/** A review read back from disk. */
export class StoredReview {
  private constructor(
    /** Where it was read from. `<memory>` when it was parsed from text. */
    readonly path: string,
    private readonly _raw: unknown,
    private readonly _data: ReviewRecordJson,
  ) {}

  static parse(text: string, path = IN_MEMORY): StoredReview {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err: any) {
      throw new Error(`${path}: not a review record (${err?.message ?? err})`);
    }

    const parsed = reviewRecordSchema.safeParse(raw);
    if (parsed.success) return new StoredReview(path, raw, parsed.data);

    // A record from a later build is worth its own sentence. Nothing is wrong
    // with the file, and telling someone their review is malformed when it is
    // merely newer sends them looking for a corruption that is not there.
    const version = (raw as { version?: unknown } | null)?.version;
    if (typeof version === 'number' && version !== RECORD_VERSION) {
      throw new Error(`${path}: review record version ${version}, and this build reads ${RECORD_VERSION}`);
    }
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new Error(`${path}: not a review record — ${issue?.message ?? 'unrecognised shape'}${where}`);
  }

  static read(path: string): StoredReview {
    return StoredReview.parse(readFileSync(path, 'utf-8'), path);
  }

  /** The file it was read from, or undefined when it was parsed from text. */
  get file(): string | undefined {
    if (this.path === IN_MEMORY) return undefined;
    return this.path;
  }

  get id(): string {
    return this._data.id;
  }

  /** When the review was written, ISO 8601. */
  get at(): string {
    return this._data.at;
  }

  get repo(): ReviewRecordJson['repo'] {
    return this._data.repo;
  }

  get summary(): string {
    return this._data.summary;
  }

  get coverage(): ReviewRecordJson['coverage'] {
    return this._data.coverage;
  }

  /** How the run went: model, effort, spend. Passed through as stored. */
  get run(): ReviewRecordJson['run'] {
    return this._data.run;
  }

  /** What a refute pass did, when one ran. */
  get refuted(): ReviewRecordJson['refuted'] {
    return this._data.refuted;
  }

  /** This review against the one before it, when there was one. */
  get reconciled(): ReviewRecordJson['reconciled'] {
    return this._data.reconciled;
  }

  /** Why the run stopped early, when it did. A record of an unfinished review. */
  get stopped(): ReviewRecordJson['stopped'] {
    return this._data.stopped;
  }

  /**
   * The recommendation the run printed.
   *
   * Read when asked for rather than on load. A damaged verdict should refuse
   * the report that needs it, not the reconciliation that only needs the
   * findings.
   */
  verdict(): Verdict {
    try {
      return Verdict.fromJSON(this._data.verdict);
    } catch (err: any) {
      throw new Error(`${this.path}: ${err?.message ?? err}`);
    }
  }

  /**
   * The findings, in the order the report numbered them.
   *
   * Each identity is recomputed from the stored anchor rather than read off
   * the file. The anchor is the fact; the fingerprint is a function of it, and
   * a record carrying an id that its own anchor no longer produces is a record
   * that would quietly match the wrong correction.
   */
  findings(): Finding[] {
    return this._data.findings.map((f) => new Finding(f, CodeAnchor.of(f.anchor)));
  }

  /** The finding the report called `#n`, counting from 1. */
  numbered(n: number): Finding | undefined {
    if (!Number.isInteger(n) || n < 1) return undefined;
    return this.findings()[n - 1];
  }

  /** What was taken out of this review, and by whose hand. */
  suppressed(): Suppression[] {
    return (this._data.suppressed ?? []).map(
      (s) => new Suppression(new Finding(s.finding, CodeAnchor.of(s.finding.anchor)), s.ground, s.reason ?? undefined),
    );
  }

  /** The record exactly as stored, including anything a later build added. */
  toJSON(): unknown {
    return this._raw;
  }
}
