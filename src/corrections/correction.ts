// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Finding } from '../findings.js';
import {
  CORRECTION_VERSION,
  correctionSchema,
  LABEL_RULES,
  type CorrectionJson,
  type CorrectionLabel,
  type LabelRule,
} from './schema.js';

/** Everything a ruling needs besides the words it was typed in. */
export interface CorrectionInput {
  label: CorrectionLabel;
  finding: Finding;
  reason?: string | undefined;
  citations?: readonly string[];
  /** The review that printed the number, so `#3` stays meaningful later. */
  review: string;
  target: string;
  branch: string | null;
  by: string;
  at?: string;
}

/**
 * One human ruling on one finding.
 *
 * Keyed to the fingerprint rather than to a line, because the content anchor is
 * what survives the edits a developer makes while answering — the ruling has to
 * still be about the same defect after the file around it moves.
 *
 * It is a record of something said, not a row to be updated. Ruling twice on
 * one finding writes twice, the later one wins, and both stay readable: "I said
 * intentional and I was wrong" is itself a fact about this repository.
 */
export class Correction {
  readonly label: CorrectionLabel;
  readonly fingerprint: string;
  readonly reason: string | undefined;
  readonly citations: readonly string[];
  readonly review: string;
  readonly target: string;
  readonly branch: string | null;
  readonly by: string;
  readonly at: string;
  /** The finding as it read when the ruling was made. */
  readonly finding: CorrectionJson['finding'];

  private constructor(data: CorrectionJson) {
    this.label = data.label;
    this.fingerprint = data.fingerprint;
    this.reason = data.reason ?? undefined;
    this.citations = data.citations;
    this.review = data.review;
    this.target = data.repo.target;
    this.branch = data.repo.branch;
    this.by = data.by;
    this.at = data.at;
    this.finding = data.finding;
  }

  static of(input: CorrectionInput): Correction {
    return new Correction({
      version: CORRECTION_VERSION,
      at: input.at ?? new Date().toISOString(),
      by: input.by,
      label: input.label,
      fingerprint: input.finding.id,
      reason: input.reason?.trim() || null,
      citations: [...(input.citations ?? [])],
      review: input.review,
      repo: { target: input.target, branch: input.branch },
      finding: {
        path: input.finding.path,
        line: input.finding.line,
        title: input.finding.title,
        severity: input.finding.severity,
        category: input.finding.category,
      },
    });
  }

  /** One line of the ledger, back as a ruling. */
  static parse(text: string, where: string): Correction {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err: any) {
      throw new Error(`${where}: not a correction (${err?.message ?? err})`);
    }
    const parsed = correctionSchema.safeParse(raw);
    if (parsed.success) return new Correction(parsed.data);

    // Said apart from a malformed line, as the review record does it: a ruling
    // from a later build is not a broken one, and sending someone to look for
    // a corruption that is not there costs them an hour.
    const version = (raw as { version?: unknown } | null)?.version;
    if (typeof version === 'number' && version !== CORRECTION_VERSION) {
      throw new Error(`${where}: correction version ${version}, and this build reads ${CORRECTION_VERSION}`);
    }
    const issue = parsed.error.issues[0];
    const at = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new Error(`${where}: not a correction — ${issue?.message ?? 'unrecognised shape'}${at}`);
  }

  get rule(): LabelRule {
    return LABEL_RULES[this.label];
  }

  /** May a refute pass stand on this? */
  get grounds(): boolean {
    return this.rule.grounds;
  }

  /** Does the finding stop being reported? */
  get silences(): boolean {
    return this.rule.silences;
  }

  /** May this become a claim the reviewer is told up front? */
  get teaches(): boolean {
    return this.rule.teaches;
  }

  /**
   * Is this ruling in force on a branch?
   *
   * A repo-wide ruling is in force everywhere. A branch-scoped one is in force
   * where it was said and nowhere else — including on a detached HEAD, where
   * the branch is null on both sides and the comparison still holds.
   */
  appliesTo(branch: string | null): boolean {
    return this.rule.reach === 'repo' || this.branch === branch;
  }

  /** What this ruling does to a later review, in a sentence. */
  effect(): string {
    const where = this.rule.reach === 'repo' ? 'on every branch of this repository' : 'on this branch';
    if (this.grounds) return `a ground a refute pass may stand on, ${where}`;
    if (this.silences) return `not reported again ${where}; still held to be a real defect`;
    return `recorded as agreement ${where}; it changes no later review`;
  }

  /**
   * The ruling, what it rests on, and what it will do — as a claim describes
   * itself, because the two are read side by side.
   */
  describe(): string {
    const meta = [this.fingerprint, this.by, this.at.slice(0, 10), ...(this.citations.length ? [`cites ${this.citations.join(' ')}`] : [])];
    return [
      `• ${this.label}  ${this.finding.path}:${this.finding.line}  ${this.finding.title}`,
      `  ${meta.join(' · ')}`,
      ...(this.reason ? [`  "${this.reason}"`] : []),
      `  ${this.effect()}`,
    ].join('\n');
  }

  /**
   * The ruling as one line: whose answer it is, and what they said.
   *
   * The finding is left out. Both callers are already printing it: the
   * suppressed block in a report, and the brief a refute pass is given.
   */
  oneLine(): string {
    return `${this.by} ruled it ${this.label} on ${this.at.slice(0, 10)}${this.reason ? `: "${this.reason}"` : ''}`;
  }

  toJSON(): CorrectionJson {
    return {
      version: CORRECTION_VERSION,
      at: this.at,
      by: this.by,
      label: this.label,
      fingerprint: this.fingerprint,
      reason: this.reason ?? null,
      citations: [...this.citations],
      review: this.review,
      repo: { target: this.target, branch: this.branch },
      finding: this.finding,
    };
  }
}
