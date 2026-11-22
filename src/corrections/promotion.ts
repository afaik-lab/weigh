// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Claim } from '../knowledge/claim.js';
import type { Knowledge } from '../knowledge/store.js';
import { Scope } from '../memory/scope.js';
import type { Correction } from './correction.js';

/** How many neighbours to look through for a claim's exact sentence. */
const TAUGHT_PROBE = 10;

/**
 * The confidence a promoted claim is written at.
 *
 * Above the 0.7 a writer gets for free, because a human typed it and the
 * taxonomy made them cite code for it. Not 1.0: the sentence is theirs, and
 * people are wrong about their own repositories too.
 */
const CITED_BY_A_HUMAN = 0.9;

/** `applies` marker for a claim that holds everywhere. See `Claim.isHouseRule`. */
const EVERYWHERE = '*';

/**
 * What a ruling teaches, written where the next review will read it.
 *
 * This is the difference between a filter and a loop. A ledger lookup runs
 * forever: the finding is produced on every review of the file and taken out
 * again afterwards. A promoted claim reaches the reviewer before it forms a
 * view, so the finding is never born.
 *
 * It promotes the human's reason, not their ruling. Two labels teach, and both
 * were made to supply a reason for exactly this: an `intentional` says how the
 * repository does things, and an `incorrect` had to point at the code that
 * shows the misreading. "You misread line 8" generalises to nothing, while
 * "baskets are validated as arrays at src/dto.ts:12" is a fact about the code
 * that holds next week too. Same ruling, useful half.
 *
 * The reason goes in verbatim. A model asked to phrase it better is a model
 * paraphrasing an invariant, which is the thing `Knowledge.add` passes
 * `infer: false` to prevent — and a claim in the ruler's words is one they can
 * recognise when a later review quotes it back at them.
 *
 * One rule holds the whole thing up: what is written is a positive claim about
 * the code, never an instruction about reviewing. "qty is validated at
 * dto.ts:12" is bounded and falsifiable — delete the validation and the claim
 * is wrong, and the finding comes back. "Stop reporting overflow in total.js"
 * is unbounded, unfalsifiable, and teaches the reviewer towards silence, which
 * is the failure this taxonomy calls the one nobody ever finds out about.
 */
export class Promotion {
  constructor(
    private readonly _knowledge: Knowledge,
    private readonly _onWarn?: (message: string) => void,
  ) {}

  /** Whether anything can be written at all. */
  get enabled(): boolean {
    return this._knowledge.enabled;
  }

  /** Why nothing can be written, when nothing can. */
  get reason(): string | undefined {
    return this._knowledge.reason;
  }

  /**
   * The claim one ruling teaches, or nothing when it teaches nothing.
   *
   * Pure, and separate from writing it, so what a label turns into can be
   * asserted without a store — and so a caller can show someone what would be
   * written before it is.
   *
   * The two shapes differ in where they hold. An `intentional` is a rule of
   * the house: `applies: ['*']`, which `Recall` injects into every review of
   * the repository, because a convention the reviewer only hears about when it
   * touches one file is a convention it will break in the next. An
   * `incorrect` is a fact about particular code, so it is globbed to the paths
   * it came from — the guarantee where it matters, and proximity everywhere
   * else. That is also what answers the objection the taxonomy raised against
   * teaching from a misreading: the claim does not enter every later prompt,
   * only the reviews that touch those files.
   */
  static claimFor(correction: Correction, options: { commit?: string; now?: Date } = {}): Claim | undefined {
    if (!correction.teaches) return undefined;
    // Both labels that teach are refused without a reason, so this is a record
    // written by hand or before that was enforced. Nothing can be learned from
    // a bare "no".
    if (!correction.reason) return undefined;

    const house = correction.label === 'intentional';
    // The finding's own location is evidence, and for an `intentional` it is
    // usually the only evidence there is: the label needs a reason and not a
    // citation, because the code being called deliberate is the code the
    // finding already named.
    const evidence = [...new Set([`${correction.finding.path}:${correction.finding.line}`, ...correction.citations])];

    return Claim.parse(
      {
        kind: house ? 'convention' : 'invariant',
        statement: correction.reason,
        evidence,
        applies: house ? [EVERYWHERE] : Promotion._paths(evidence),
        confidence: CITED_BY_A_HUMAN,
        provenance: {
          source: 'correction',
          // When the ruling was made, not when it was promoted. A claim
          // promoted late is as old as the sentence in it.
          at: correction.at,
          ...(options.commit && { commit: options.commit }),
        },
      },
      options.now,
    );
  }

  /**
   * What a batch of rulings teaches: one claim per reason.
   *
   * Two rulings that give the same reason are one claim, as they are to
   * `pending`. The store keeps what it is handed word for word, so written
   * twice the sentence would be recalled twice and paid for twice.
   *
   * Merged rather than dropped. An `incorrect` claim is pinned to the files
   * its finding came from, so the same reason given for findings in two files
   * has to hold in both — keeping only the first would stop it being recalled
   * for the second. It dates from the earliest of the rulings, since a claim
   * is as old as the first time someone said it.
   */
  static claimsFor(corrections: readonly Correction[], options: { commit?: string; now?: Date } = {}): Claim[] {
    const groups = new Map<string, Claim[]>();
    for (const correction of corrections) {
      const claim = Promotion.claimFor(correction, options);
      if (!claim) continue;
      const key = `${claim.kind}:${claim.statement}`;
      groups.set(key, [...(groups.get(key) ?? []), claim]);
    }
    return [...groups.values()].map((group) => (group.length === 1 ? group[0]! : Promotion._merged(group, options.now)));
  }

  private static _merged(claims: readonly Claim[], now?: Date): Claim {
    const first = claims[0]!;
    const union = (pick: (claim: Claim) => readonly string[]) => [...new Set(claims.flatMap(pick))];
    return Claim.parse(
      {
        kind: first.kind,
        statement: first.statement,
        evidence: union((claim) => claim.evidence),
        applies: union((claim) => claim.applies),
        confidence: first.confidence,
        provenance: {
          source: first.source,
          at: claims.map((claim) => claim.at).sort()[0]!,
          ...(first.commit && { commit: first.commit }),
        },
      },
      now,
    );
  }

  /**
   * Writes what these rulings teach, and says what it could not write.
   *
   * Never throws, and never fails its caller. A ruling is recorded in the
   * ledger before this runs, so a store that is down costs the loop its
   * compounding and leaves the filter — the finding is reported and taken out
   * again, which is noisier than it should be rather than quieter. That is the
   * direction everything else here fails in too.
   *
   * One write per claim rather than one batch, so a backend that fails on the
   * third of three still has the first two, and what comes back is what the
   * store accepted rather than what it was offered.
   *
   * Through `claimsFor`, so two rulings in one batch with the same reason are
   * one write. `pending` cannot catch those: neither is in the store when it
   * looks.
   */
  async of(corrections: readonly Correction[], target: string, options: { commit?: string } = {}): Promise<Claim[]> {
    const claims = Promotion.claimsFor(corrections, options);
    if (claims.length === 0) return [];

    if (!this._knowledge.enabled) {
      this._onWarn?.(
        `${claims.length} ruling(s) teach something, but memory is off — ${this.reason ?? 'no backend'}. ` +
          'They stay in the ledger; run `nimbus corrections promote` once a backend is configured.',
      );
      return [];
    }

    const scope = Scope.repo(target);
    const written: Claim[] = [];
    for (const claim of claims) {
      try {
        written.push(...(await this._knowledge.add([claim], scope)));
      } catch (err: any) {
        this._onWarn?.(`not promoted — ${err?.message ?? err}`);
      }
    }
    return written;
  }

  /**
   * The rulings here that nothing in the store has learned yet.
   *
   * Matched on the statement, which is the sentence the human wrote: the
   * claim record carries its source and its evidence but not the fingerprint
   * it came from, so two rulings that gave the same reason count as one claim.
   * That is the harmless direction — the claim is there either way — and the
   * exact join waits for a reason to need it, which is a slice that has to
   * retract a promoted claim when its ruling is overruled.
   *
   * One search per claim, by its own words, rather than one capped listing of
   * the repository: past the cap a claim already written would fall out of
   * the sample and be written again, so "already taught" would depend on a
   * limit that exists for prompt size. The exact sentence is its own nearest
   * neighbour, so a handful of results is enough to find it.
   */
  async pending(corrections: readonly Correction[], target: string): Promise<Correction[]> {
    const scope = Scope.repo(target);
    const pending: Correction[] = [];
    for (const correction of corrections) {
      const claim = Promotion.claimFor(correction);
      if (claim && !(await this._taught(claim, scope))) pending.push(correction);
    }
    return pending;
  }

  private async _taught(claim: Claim, scope: Scope): Promise<boolean> {
    // No floor: the configured threshold is tuned for recall into a prompt,
    // and an exact match must not be dropped by it.
    const near = await this._knowledge.search(claim.text(), scope, { topK: TAUGHT_PROBE, threshold: 0 });
    return near.some((one) => one.source === 'correction' && one.statement === claim.statement);
  }

  /** The file paths in a list of evidence, each without its line part. */
  private static _paths(evidence: readonly string[]): string[] {
    return [...new Set(evidence.map((one) => one.replace(/:\d+(?:-\d+)?$/, '')).filter(Boolean))];
  }
}
