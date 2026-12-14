// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { FindingSet, Suppression, type Finding } from '../findings.js';
import type { Correction } from './correction.js';

/**
 * The rulings that apply to this review, keyed by the finding each is about.
 *
 * Two callers ask different questions of them. The report asks whether to stop
 * showing a finding: that is `applyTo`, and it needs no model call, because
 * what to report is not a question anyone needs a second opinion on. The
 * refuter asks whether it may kill a finding by citing a human: that is
 * `grounds`, which its `corrected` ground is checked against.
 *
 * The two get different answers. A `wont-fix` means "real, and not now", which
 * is enough to stop reporting but is not an argument that the finding is wrong.
 * Which labels do which is decided in the taxonomy; this class only reads
 * `silences` and `grounds` off a correction.
 *
 * Nothing here touches disk. The caller reads the ledger, as it reads the
 * recalled claims and the prior review. That also makes failure safe: a ledger
 * that cannot be read gives an empty set, so nothing is silenced and nothing is
 * grounded, and the review says too much rather than too little. "Could not
 * check" must never come out as "nobody ruled".
 */
export class CorrectionSet {
  private constructor(private readonly _byFingerprint: ReadonlyMap<string, Correction>) {}

  /**
   * Indexes rulings by the finding they are about. The latest one wins.
   *
   * `Corrections.inForce` has already picked the latest and filtered by branch.
   * This picks the latest again instead of trusting the input. If someone later
   * builds a set from the whole ledger by mistake, it still holds the current
   * ruling on each finding, not whichever one was written first.
   */
  static of(corrections: readonly Correction[]): CorrectionSet {
    const byFingerprint = new Map<string, Correction>();
    for (const correction of corrections) {
      const held = byFingerprint.get(correction.fingerprint);
      if (!held || held.at <= correction.at) byFingerprint.set(correction.fingerprint, correction);
    }
    return new CorrectionSet(byFingerprint);
  }

  /** Nobody has ruled, or nobody could be asked. The two behave alike here. */
  static empty(): CorrectionSet {
    return new CorrectionSet(new Map());
  }

  get size(): number {
    return this._byFingerprint.size;
  }

  get isEmpty(): boolean {
    return this._byFingerprint.size === 0;
  }

  /**
   * The rulings recorded after `at`, oldest first.
   *
   * What a review of a commit already reviewed has not yet heard. Promoted
   * claims need no check of their own: promotion happens when a ruling is
   * recorded, and the claim carries the ruling's time, so a claim newer than
   * a review always comes with a ruling newer than it.
   *
   * Both sides are ISO 8601 in UTC, so comparing the strings compares the times.
   */
  newerThan(at: string): Correction[] {
    return [...this._byFingerprint.values()]
      .filter((c) => c.at > at)
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  /** For the line a run prints before it starts. */
  describe(): string {
    return `${this.size} ruling(s) in force`;
  }

  /**
   * The ruling a refute pass may stand on, when a human made one.
   *
   * Only the two labels the taxonomy marks as grounds come back. The other
   * three are in force, but they are not arguments. Agreeing with a finding is
   * no reason to drop it, and a defect someone put off is still a defect. A
   * pass allowed to kill on those would be learning to stop mentioning known
   * bugs, and nobody ever sees that failure.
   */
  grounds(fingerprint: string): Correction | undefined {
    const correction = this._byFingerprint.get(fingerprint);
    return correction?.grounds ? correction : undefined;
  }

  /**
   * The findings that survive the rulings, carrying the ones that do not.
   *
   * Silenced findings are suppressed, not dropped, like a refute kill or a
   * confidence floor. A finding that disappears between review and report
   * looks the same as one that was never found. The ruler has the strongest
   * claim to see it anyway: they are the one who asked for the silence, and
   * the report is where they check it was heard.
   *
   * Only the labels that silence take anything out. A finding a human called a
   * misreading is still reported, because the code may have changed since and
   * made the claim true. Checking that is the refuter's job. The taxonomy makes
   * that split; this is not a cautious reading of it.
   */
  applyTo(findings: FindingSet): FindingSet {
    if (this.isEmpty) return findings;

    const kept: Finding[] = [];
    const answered: Suppression[] = [];
    for (const finding of findings) {
      const correction = this._byFingerprint.get(finding.id);
      if (!correction?.silences) {
        kept.push(finding);
        continue;
      }
      answered.push(new Suppression(finding, 'answered', correction.oneLine()));
    }

    return new FindingSet(kept, [...findings.suppressed, ...answered]);
  }
}
