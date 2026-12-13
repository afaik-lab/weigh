// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { FindingSet, Suppression, type Finding, type Severity } from '../findings.js';

/** Severities a re-review does not report as new, however sure it is. */
const MINOR: readonly Severity[] = ['low', 'nit'];

/**
 * The bar a new finding has to clear on a re-review.
 *
 * A re-review reads a commit that was already read in full, to weigh what
 * people said about its findings. Read again, the same code yields a fresh
 * batch of small findings every time, and the loop of ruling and re-reviewing
 * never settles. The prompt says new findings are not expected; this is the
 * same rule, applied after the call, where it does not depend on the model
 * listening.
 *
 * Two parts. A new low or nit finding is held back whatever its confidence:
 * one worth raising would have been raised the first time. Anything else has
 * to clear a higher confidence floor than a first review asks for.
 *
 * Only new findings. The last review's findings were judged when they were
 * first reported, and what a re-review is for is ruling on them, not filtering
 * them again. Held back, not deleted: a withheld finding shows in the
 * suppressed section with its rating, as the confidence floor's do.
 */
export class NewFindingBar {
  constructor(private readonly _floor: number) {}

  /** `reported` with every new finding that falls short moved to suppressed. `known` holds the prior fingerprints. */
  applyTo(reported: FindingSet, known: ReadonlySet<string>): FindingSet {
    const kept: Finding[] = [];
    const held: Suppression[] = [];
    for (const finding of reported) {
      const reason = known.has(finding.id) ? undefined : this._shortfall(finding);
      if (reason) held.push(new Suppression(finding, 'rereview', reason));
      else kept.push(finding);
    }
    if (held.length === 0) return reported;
    return new FindingSet(kept, [...reported.suppressed, ...held]);
  }

  /** Why a new finding falls short, or nothing when it clears the bar. */
  private _shortfall(finding: Finding): string | undefined {
    const rated = finding.confidence.toFixed(2);
    if (MINOR.includes(finding.severity)) {
      return `a new ${finding.severity} finding on a re-review, rated ${rated}; only medium or worse is reported`;
    }
    if (finding.confidence < this._floor) {
      return `a new finding on a re-review, rated ${rated}, below the ${this._floor.toFixed(2)} re-review floor`;
    }
    return undefined;
  }
}
