// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Claim } from './claim.js';

/** Why a claim is in front of the reviewer. Printed beside it. */
export type Mechanism = 'always' | 'path' | 'proximity' | 'listed';

/**
 * One claim on its way into a review, and how it got there.
 *
 * The mechanism is kept because it is the difference between a guarantee and a
 * guess: a claim that is in because its glob names the file under review is
 * worth more than one that scored well against a hunk, and a reader calibrating
 * the retrieval has no way to tell those apart afterwards otherwise.
 */
export class RecalledClaim {
  constructor(
    readonly claim: Claim,
    readonly mechanism: Mechanism,
    /** The changed file that pulled it in, for `path` and `proximity`. */
    readonly because: string | undefined = undefined,
  ) {}

  /** The key a block dedupes on: four mechanisms can find the same claim. */
  get key(): string {
    return this.claim.id ?? this.claim.statement;
  }

  /** The claim as the model reads it: the sentence, then why it is here. */
  describe(): string[] {
    const meta = [this.why(), `confidence ${this.claim.confidence.toFixed(2)}`].filter(Boolean).join(' · ');
    return [
      `- ${this.claim.kind}: ${this.claim.statement}`,
      `  ${meta} · checkable at ${this.claim.evidence.join(', ')}`,
    ];
  }

  /**
   * Why this claim is here, in words.
   *
   * Empty for a claim that was listed rather than found: its block says where
   * it came from, and "it was in the list" is not a reason worth a line.
   */
  why(): string {
    switch (this.mechanism) {
      case 'always':
        return 'holds everywhere in this repository';
      case 'path':
        return `governs ${this.because ?? 'files in this change'}`;
      case 'proximity':
        return `related to ${this.because ?? 'this change'}`;
      case 'listed':
        return '';
    }
  }

  toJSON(): Record<string, unknown> {
    return {
      ...this.claim.toJSON(),
      mechanism: this.mechanism,
      ...(this.because && { because: this.because }),
    };
  }

  /**
   * One line for the calibration view, where the score is the point.
   *
   * The similarity comes first because it is what the recall floor is
   * compared with. The blended score is printed beside it for reference.
   */
  explain(): string {
    const { similarity, score } = this.claim;
    const parts = [`[${this.mechanism}]`];
    if (similarity !== undefined) parts.push(`similarity ${similarity.toFixed(3)}`);
    if (score !== undefined) parts.push(`score ${score.toFixed(3)}`);
    const why = this.why();
    if (why) parts.push(why);
    return `  ${parts.join(' · ')}`;
  }
}
