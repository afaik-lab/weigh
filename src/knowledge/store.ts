// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import PQueue from 'p-queue';
import type { AgentConfig } from '../config.js';
import type { MemoryStore } from '../memory/index.js';
import type { Scope } from '../memory/scope.js';
import { Claim } from './claim.js';

/** What `Knowledge.confirm` stamps, and what it refuses. */
export interface ConfirmAt {
  /** The commit the claims were found to hold at. */
  commit: string;
  now?: Date;
  /** A reason to refuse one claim, or nothing to accept it. */
  check?: (claim: Claim) => string | undefined;
}

/**
 * Repository knowledge, over whichever memory backend is configured.
 *
 * Deliberately narrow: typed claims in, typed claims out, one scope at a time.
 * The store underneath takes free text and will remember anything — this is the
 * only thing allowed to write knowledge into it, so that there is one schema and
 * one place validation lives.
 *
 * Nothing here degrades quietly. `recall` swallows a failed read because a
 * review is still worth running without memory; `nimbus context` is *about* the
 * store, so a backend that is down has to say so rather than print an empty
 * list that reads as "nothing is remembered".
 */
export class Knowledge {
  constructor(
    private readonly _store: MemoryStore,
    private readonly _config: AgentConfig,
  ) {}

  get enabled(): boolean {
    return this._store.enabled;
  }

  /** Why memory is off, when it is. */
  get reason(): string | undefined {
    return this._store.reason;
  }

  /**
   * Writes claims, one call each.
   *
   * `infer: false` is the point of this method. Left to itself the backend runs
   * an LLM over what it is given and keeps whatever it decides is durable —
   * which is the right behaviour for a conversation and the wrong one for a
   * claim that has already been written, validated and cited. A paraphrase of
   * an invariant is not the invariant.
   *
   * Each claim comes back with the id the store gave it, when the store says,
   * so the writer can take one back without listing the scope to find it.
   */
  async add(claims: readonly Claim[], scope: Scope): Promise<Claim[]> {
    const written: Claim[] = [];
    for (const claim of claims) {
      const records = await this._store.add([{ role: 'user', content: claim.text() }], scope.for(this._config), {
        infer: false,
        metadata: claim.metadata(),
      });
      const id = records.length === 1 ? records[0]!.id : undefined;
      written.push(
        id
          ? Claim.fromRecord({ id, memory: claim.text(), metadata: claim.metadata(), ...(scope.id && { runId: scope.id }) })!
          : claim,
      );
    }
    return written;
  }

  /** Everything remembered in one scope, newest first where the backend says. */
  async list(scope: Scope, limit?: number): Promise<Claim[]> {
    const records = await this._store.list(scope.for(this._config), {
      ...(limit !== undefined && { limit }),
    });
    return Knowledge._claims(records);
  }

  /**
   * The claims in one scope that bear on a question.
   *
   * The caller supplies the cap and the floor rather than inheriting the
   * prompt path's, because recall into a review is tuned against claims and
   * hunks while `memory.topK` is tuned against a conversation.
   */
  async search(query: string, scope: Scope, options: { topK?: number; threshold?: number } = {}): Promise<Claim[]> {
    const records = await this._store.search(query, scope.for(this._config), {
      topK: options.topK ?? this._config.memory.topK,
      ...(options.threshold !== undefined
        ? { threshold: options.threshold }
        : this._config.memory.threshold !== undefined && { threshold: this._config.memory.threshold }),
    });
    return Knowledge._claims(records);
  }

  /** Forgets one scope. Returns how many records went, claims or not. */
  async clear(scope: Scope): Promise<number> {
    return this._store.clear(scope.for(this._config));
  }

  /**
   * Takes back claims by id, and returns what was taken.
   *
   * Every id is checked before anything is deleted: it must be a claim, and
   * one stored under this scope for this user and agent. The delete underneath
   * is by id alone, so this check is what keeps `context remove` inside the
   * repository it was run in. One bad id refuses the lot, so a typo never
   * leaves half a retraction done.
   */
  async remove(ids: readonly string[], scope: Scope): Promise<Claim[]> {
    const found = await this._owned(ids, scope, 'removed');
    await this._writeEach(found, 'removed', (claim) => this._store.delete(claim.id!));
    return found;
  }

  /**
   * Records that claims were read again at `commit` and still hold.
   *
   * The id, the text and when it was written stay as they were; only the
   * verified stamp moves. Checked exactly as `remove` checks, all before any
   * is touched.
   */
  async confirm(ids: readonly string[], scope: Scope, at: ConfirmAt): Promise<Claim[]> {
    const found = await this._owned(ids, scope, 'confirmed', at.check);
    const confirmed = found.map((claim) => claim.verifiedAt(at.commit, at.now));
    await this._writeEach(confirmed, 'confirmed', (claim) => this._store.update(claim.id!, claim.metadata()));
    return confirmed;
  }

  /** How many store calls a remove or confirm has in flight at once. */
  private static readonly _PARALLEL = 8;

  /**
   * One write per claim, a few at a time, waiting for all of them to settle.
   *
   * A failed write does not stop the others, so the error can name which
   * claims were written and which were not. Stopping at the first failure
   * would leave the rest unknown, and a retry of `remove` with every id is
   * refused once some of them are gone.
   */
  private async _writeEach(
    claims: readonly Claim[],
    verb: string,
    write: (claim: Claim) => Promise<void>,
  ): Promise<void> {
    const queue = new PQueue({ concurrency: Knowledge._PARALLEL });
    const results = await Promise.allSettled(claims.map((claim) => queue.add(() => write(claim))));
    const failed = results.flatMap((result, i) =>
      result.status === 'rejected' ? [`${claims[i]!.id} (${Knowledge._message(result.reason)})`] : [],
    );
    if (!failed.length) return;
    const done = claims.filter((_, i) => results[i]!.status === 'fulfilled').map((claim) => claim.id);
    const which = done.length ? ` (${done.join(', ')})` : '';
    const Verb = verb[0]!.toUpperCase() + verb.slice(1);
    throw new Error(`${Verb} ${done.length} of ${claims.length} claims${which}. Not ${verb}: ${failed.join('; ')}.`);
  }

  private static _message(reason: unknown): string {
    return reason instanceof Error ? reason.message : String(reason);
  }

  /**
   * The claims these ids name, each checked to be a claim stored under this
   * scope for this user and agent, or an error naming every id that is not.
   * `check` adds a caller's own reason to refuse one.
   */
  private async _owned(
    ids: readonly string[],
    scope: Scope,
    verb: string,
    check?: (claim: Claim) => string | undefined,
  ): Promise<Claim[]> {
    const owner = scope.for(this._config);
    const unique = [...new Set(ids)];
    const queue = new PQueue({ concurrency: Knowledge._PARALLEL });
    const records = await queue.addAll(unique.map((id) => () => this._store.get(id)));
    const found: Claim[] = [];
    const problems: string[] = [];
    for (const [i, id] of unique.entries()) {
      const record = records[i];
      const claim = record && Claim.fromRecord(record);
      if (!record || record.userId !== owner.userId || record.agentId !== owner.agentId) {
        problems.push(`no claim ${id}`);
      } else if (!claim) {
        problems.push(`${id} is a memory, not a claim`);
      } else if (record.runId !== owner.runId) {
        problems.push(`${id} is a claim about ${record.runId ?? 'user'}, not ${scope}`);
      } else {
        const refused = check?.(claim);
        if (refused) problems.push(`${id} ${refused}`);
        else found.push(claim);
      }
    }
    if (problems.length) throw new Error(`Nothing ${verb}: ${problems.join('; ')}.`);
    return found;
  }

  /** Records that are claims, in the order the store returned them. */
  private static _claims(records: readonly { metadata?: unknown }[]): Claim[] {
    const claims: Claim[] = [];
    for (const record of records) {
      const claim = Claim.fromRecord(record as never);
      if (claim) claims.push(claim);
    }
    return claims;
  }
}
