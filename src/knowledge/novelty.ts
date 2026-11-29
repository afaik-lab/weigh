// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import PQueue from 'p-queue';
import type { Scope } from '../memory/scope.js';
import type { Claim } from './claim.js';
import type { Knowledge } from './store.js';

/**
 * Why a claim was not written.
 *
 * - `held`: the repository already holds this sentence.
 * - `repeated`: an earlier claim in the same batch says it.
 * - `similar`: a held claim reads closely enough to be the same fact in other
 *   words. Not written, so a person or the writer can decide.
 */
export type SkipReason = 'held' | 'repeated' | 'similar';

/** A claim that was not written, and the claim it was matched to. */
export interface Skipped {
  claim: Claim;
  reason: SkipReason;
  /** The claim it matched: one held by the store, or one earlier in the batch. */
  match: Claim;
}

/**
 * Which of a batch of claims the repository does not hold yet.
 *
 * `context add` writes whatever it is handed, and the store keeps it word for
 * word. A claim written twice is recalled twice and paid for twice in every
 * review it reaches. A fleet of explorers produces duplicates by construction,
 * so this is what `context add --if-new` runs before it writes.
 *
 * Two checks, because neither is enough alone:
 *
 * - The same sentence, compared after folding case, spacing and a closing
 *   full stop. Read from one listing of the scope, not from a search, so
 *   whether it is found never depends on a similarity score.
 * - A close match in meaning, for the same fact in other words. Measured on
 *   this repository's own claims, reworded duplicates came in at 0.79 – 0.89
 *   and related but different claims at 0.71 – 0.74. Too close for a number to
 *   decide alone, so a claim above the floor is held back and named with its
 *   match, never dropped silently and never written on a guess.
 *
 * Held to the vector similarity, not the search's score: mem0 blends keyword
 * and entity matches into that and scales it by what else the search found,
 * so one pair scored 0.92 in one store and 0.49 in another. The search is by
 * the statement alone. The stored text carries the cited paths too, and
 * searching with them pushed every claim about the same files towards the
 * floor, related or not.
 */
export class Novelty {
  /** How many similarity searches run at once. */
  private static readonly _PARALLEL = 8;

  constructor(
    private readonly _knowledge: Knowledge,
    /** The score at which a held claim counts as the same fact. 1 checks exact repeats only. */
    private readonly _similar: number,
  ) {}

  /** The claims to write, and the ones held back with what they matched. */
  async sift(claims: readonly Claim[], scope: Scope): Promise<{ fresh: Claim[]; skipped: Skipped[] }> {
    const held = new Map<string, Claim>();
    for (const claim of await this._knowledge.list(scope)) {
      const key = Novelty._key(claim);
      if (!held.has(key)) held.set(key, claim);
    }

    const unseen: Claim[] = [];
    const skipped: Skipped[] = [];
    const batch = new Map<string, Claim>();
    for (const claim of claims) {
      const key = Novelty._key(claim);
      const same = held.get(key);
      const earlier = batch.get(key);
      if (same) skipped.push({ claim, reason: 'held', match: same });
      else if (earlier) skipped.push({ claim, reason: 'repeated', match: earlier });
      else {
        batch.set(key, claim);
        unseen.push(claim);
      }
    }

    if (this._similar >= 1 || unseen.length === 0) return { fresh: unseen, skipped };

    const queue = new PQueue({ concurrency: Novelty._PARALLEL });
    const nearest = await queue.addAll(unseen.map((claim) => () => this._nearest(claim, scope)));
    const fresh: Claim[] = [];
    for (const [i, claim] of unseen.entries()) {
      const match = nearest[i];
      if (match) skipped.push({ claim, reason: 'similar', match });
      else fresh.push(claim);
    }
    return { fresh, skipped };
  }

  /** The closest held claim at or above the floor, if there is one. */
  private async _nearest(claim: Claim, scope: Scope): Promise<Claim | undefined> {
    const near = await this._knowledge.search(claim.statement, scope, { topK: 3, threshold: this._similar });
    // Checked here as well: a backend that ignores the threshold must not
    // turn every nearest neighbour into a duplicate. Similarity alone where
    // the backend reports it, since a blended score moves with the store.
    const close = (one: Claim) => one.similarity ?? one.score ?? 0;
    return near.filter((one) => close(one) >= this._similar).sort((a, b) => close(b) - close(a))[0];
  }

  /** A statement with case, spacing and a closing full stop folded away. */
  private static _key(claim: Claim): string {
    const folded = claim.statement.toLowerCase().replace(/\s+/g, ' ').trim();
    // A loop rather than /[.;]+$/, which rescans from every stop in a run of
    // them that does not end the statement.
    let end = folded.length;
    while (end > 0 && (folded[end - 1] === '.' || folded[end - 1] === ';')) end--;
    return folded.slice(0, end);
  }
}
