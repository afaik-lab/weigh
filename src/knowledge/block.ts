// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Claim } from './claim.js';
import { RecalledClaim, type Mechanism } from './recalled-claim.js';

/**
 * One labelled block of what Weigh knows, and the claims in it.
 *
 * The blocks exist because the facts are different in kind. What a repository
 * is like, what has been said about this change, and how a particular person
 * reviews are three different warrants, and a flat list invites the model to
 * read a personal preference as a repository invariant. Keeping them apart also
 * disposes of a problem that would otherwise need solving: three searches
 * produce three score sets computed over different candidate pools, so nothing
 * here is ever ranked against anything from another block.
 */
export class KnowledgeBlock {
  private readonly _found: RecalledClaim[] = [];
  private readonly _seen = new Set<string>();
  /** How many entries fit the budget. All of them until `Recalled` says less. */
  private _kept: number | undefined;

  constructor(
    /** The heading the model reads. */
    readonly label: string,
    /** One line under it saying what kind of fact this is. */
    readonly note: string,
    /**
     * Which block gets the budget first.
     *
     * Lower goes first. The thread on this change leads, because a correction
     * that does not reach the model is the silent failure this whole loop
     * exists to prevent.
     */
    readonly priority: number,
    options: { capped?: boolean } = {},
  ) {
    this.capped = options.capped ?? true;
  }

  /**
   * Whether the budget can leave claims of this block out.
   *
   * Only the thread on this change is uncapped. It goes in whole, however long
   * it is, and the other blocks share what is left.
   */
  readonly capped: boolean;

  /**
   * Adds a claim, unless this block already has it.
   *
   * Four mechanisms can find the same claim, and the first one to find it is
   * the one worth printing: "this is a rule of the house" is a better reason
   * than "it scored 0.61 against a hunk".
   */
  add(claim: Claim, mechanism: Mechanism, because?: string): void {
    const entry = new RecalledClaim(claim, mechanism, because);
    if (this._seen.has(entry.key)) return;
    this._seen.add(entry.key);
    this._found.push(entry);
  }

  has(claim: Claim): boolean {
    return this._seen.has(claim.id ?? claim.statement);
  }

  get size(): number {
    return this._found.length;
  }

  get isEmpty(): boolean {
    return this._found.length === 0;
  }

  /** Everything found, budget or no budget. What calibration reads. */
  get found(): readonly RecalledClaim[] {
    return this._found;
  }

  /** The claims that fit. */
  get kept(): readonly RecalledClaim[] {
    return this._found.slice(0, this._kept ?? this._found.length);
  }

  /** How many were found and left out. Named in the block, never dropped silently. */
  get dropped(): number {
    return this._found.length - this.kept.length;
  }

  /** Called once by `Recalled`, which owns the budget. */
  keep(count: number): void {
    this._kept = Math.max(0, Math.min(count, this._found.length));
  }

  toJSON(): Record<string, unknown> {
    return {
      label: this.label,
      claims: this._found.map((entry) => entry.toJSON()),
      kept: this.kept.length,
      dropped: this.dropped,
    };
  }
}
