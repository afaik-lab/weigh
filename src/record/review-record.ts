// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomBytes } from 'crypto';
import type { ReviewContext } from '../context.js';
import type { ReviewResult } from '../reviewer.js';
import { VERSION } from '../version.js';
import { RECORD_VERSION, type ReviewRecordJson } from './schema.js';

/**
 * What the command knew about the run that the result does not carry.
 *
 * Stored so the report can be printed again from the record alone. Each is
 * absent when it does not apply, and a record without them still prints.
 */
export interface RunNotes {
  confidenceFloor?: number;
  rereviewConfidenceFloor?: number;
  /** One line on what was recalled, when anything was. */
  recalled?: string;
  /** How many rulings a re-review of the same commit was run for. */
  rulings?: number;
}

/** One review, on its way to disk or to `--json`. */
export class ReviewRecord {
  constructor(
    readonly id: string,
    private readonly _context: ReviewContext,
    private readonly _result: ReviewResult,
    private readonly _at: Date = new Date(),
    private readonly _notes: RunNotes = {},
  ) {}

  /**
   * A review's name, minted before the run starts.
   *
   * Timestamped like a session transcript, so a directory of them sorts
   * chronologically — but minted here rather than read off a session file. The
   * identity has to exist whether or not anything is written: `--no-session`
   * suppresses the record, and a run that kept nothing still has a name while
   * it is running.
   *
   * The suffix is there because the timestamp alone is not an identity. Two
   * terminals reviewing one branch can start in the same millisecond, and the
   * second record would land on the first — which is the one the next
   * reconciliation reads.
   */
  static newId(now: Date = new Date()): string {
    return `${now.toISOString().replace(/[:.]/g, '-')}-${randomBytes(2).toString('hex')}`;
  }

  toJSON(): ReviewRecordJson {
    const result = this._result;
    const notes = this._notes;
    return {
      version: RECORD_VERSION,
      id: this.id,
      at: this._at.toISOString(),
      repo: this._context.repo,
      verdict: result.verdict.toJSON(),
      // Top level, beside the verdict rather than inside `run`: whether the
      // review finished is the first thing a consumer has to know about it.
      ...(result.stopped && { stopped: result.stopped }),
      summary: result.summary,
      // Ranked, which is also how the terminal numbers them — so `#3` in a
      // report someone is reading is `findings[2]` here. Resolving a
      // correction against a different order would attach it to the wrong
      // finding, which is the one mistake a correction must not make.
      findings: result.findings.toJSON(),
      // Whenever something was taken out, by either hand. `refuted` is separate
      // and stays absent unless a pass ran: an always-present empty block would
      // say a second pass looked and found nothing, which is a different claim
      // from nobody having looked.
      ...(result.findings.suppressed.length > 0 && {
        suppressed: result.findings.suppressed.map((s) => s.toJSON()),
      }),
      ...(result.refuted && { refuted: { ...result.refuted } }),
      ...(result.reconciled && {
        reconciled: { ...result.reconciled.toJSON(), ...(notes.rulings && { rulings: notes.rulings }) },
      }),
      coverage: {
        changed: result.coverage.changedCount,
        opened: result.coverage.opened,
        unopened: result.coverage.unopened,
        ratio: result.coverage.ratio,
        sinceLastReview: result.coverage.sinceLastReview,
      },
      run: {
        // Which weigh found these. An exported ruling carries it, so the eval
        // can tell a finding from an old prompt from one from a new prompt.
        // Added to version 1: `run` is passed through on load, so records
        // without it still read.
        weigh: VERSION,
        model: result.model,
        effort: result.effort,
        channel: result.channel,
        nudges: result.nudges,
        durationMs: result.durationMs,
        usage: { ...result.usage },
        ...(notes.confidenceFloor !== undefined && { confidenceFloor: notes.confidenceFloor }),
        ...(notes.rereviewConfidenceFloor !== undefined && {
          rereviewConfidenceFloor: notes.rereviewConfidenceFloor,
        }),
        ...(notes.recalled && { recalled: notes.recalled }),
      },
    };
  }
}
