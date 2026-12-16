// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { appendFileSync, existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ensureDir, paths } from '../paths.js';
import { repoSlug } from '../target.js';
import { Correction } from './correction.js';

/**
 * Where human rulings are kept, and how one is found again.
 *
 * **A file, and not the store alone**, with the reasoning beside the code.
 * The original argument was that Mem0 is a semantic store while this
 * lookup is exact; scoped reads settled that part — a list at target scope
 * answers with a change's records exactly, and matching a fingerprint over them
 * is not a similarity search. What is left is the dependency and the answer
 * shape, and both point here. A correction has to be recordable on a machine
 * with no backend configured, because corrections are the loop this whole
 * project is for and a feature that needs Qdrant to say "that is intentional"
 * is a feature most repositories never use. And a refuter asking "did a human
 * rule on this" needs a definite no: a store that is down would turn no record
 * into no answer, and a kill would rest on a question nobody answered.
 *
 * The store still gets its half. Promotion writes an `intentional` out as a
 * convention claim in repo scope, where recall by meaning is exactly the point
 * — the general truth goes in the store, the exact ruling stays here.
 *
 * **Not the whole answer once CI runs this**, and the blocker is identity
 * rather than the medium. A ruling recorded on a runner is in a home directory
 * that is deleted with the container, and one recorded here is keyed to a path
 * no runner has: `repoSlug` hashes the absolute root, so `/home/runner/work/…`
 * is a different repository, and a store record would be no better off — every
 * read is filtered by `userId`, which defaults to `$USER`. Either way a ruling
 * is one person's, on one machine.
 *
 * Settled on the shape, not yet built. With a memory backend enabled the store
 * is where a ruling goes, because it is the only half that crosses machines,
 * and this file stays as the write that needs no backend and no network; both
 * are read and `inForce`'s latest-wins per fingerprint resolves the overlap.
 * Two rules come with it: `infer: false`, so extraction cannot paraphrase the
 * one record that has to be quoted back; and a store that cannot be read counts
 * as *unknown* rather than *no*, so a refuter may not kill a finding on a
 * ruling it failed to fetch — a read failure makes a review noisier, never
 * quieter. What both halves wait on is an identity that is neither this path
 * nor this person: the remote's `owner/repo`, and a user that is a team. A
 * correction is the first record here that is not a personal memory. That
 * identity is the GitHub phase's to decide, which is also where PR comments
 * arrive — as the input, not as the ledger, since a per-PR thread cannot hold a
 * ruling that reaches every branch.
 *
 * One file per repository, keyed by the same slug a review and a memory scope
 * use, so the three cannot disagree about which repository they mean. Lines
 * rather than a document, because a ruling is an event: appending is atomic
 * enough for a human typing one at a time, and rewriting a file to record what
 * someone said invites losing what they said before.
 */
export class Corrections {
  constructor(private readonly _dir: string = paths.corrections()) {}

  get dir(): string {
    return this._dir;
  }

  fileFor(target: string): string {
    return join(this._dir, `${repoSlug(target)}.jsonl`);
  }

  /** Writes one ruling and returns the path it landed in. */
  record(correction: Correction): string {
    const path = this.fileFor(correction.target);
    ensureDir(this._dir);
    appendFileSync(path, JSON.stringify(correction.toJSON()) + '\n');
    return path;
  }

  /**
   * Every ruling ever recorded about a repository, oldest first.
   *
   * Strict: a line it cannot read throws, naming the line. This file is small,
   * hand-editable and the only record of what a human decided — skipping a
   * line that will not parse would silently drop a ruling, which looks exactly
   * like never having made it. Callers on the review path are the ones that
   * degrade, and they do it where a reader can see the warning.
   */
  all(target: string): Correction[] {
    return this._read(this.fileFor(target));
  }

  /**
   * Every ruling in every repository's file.
   *
   * For an export that covers all of them. Strict, as `all` is: a line that
   * will not parse is named rather than skipped.
   */
  everywhere(): Correction[] {
    if (!existsSync(this._dir)) return [];
    return readdirSync(this._dir)
      .filter((name) => name.endsWith('.jsonl'))
      .sort()
      .flatMap((name) => this._read(join(this._dir, name)));
  }

  /**
   * The rulings in force for one branch — the latest one per finding.
   *
   * Latest wins, and only the latest: ruling again on a finding is how someone
   * changes their mind, and a refuter handed both answers would be choosing
   * between them on its own.
   */
  inForce(target: string, branch: string | null): Correction[] {
    const latest = new Map<string, Correction>();
    for (const correction of this.all(target)) {
      if (!correction.appliesTo(branch)) continue;
      const held = latest.get(correction.fingerprint);
      if (!held || held.at <= correction.at) latest.set(correction.fingerprint, correction);
    }
    return [...latest.values()];
  }

  /** The ruling in force on one finding, if a human has made one. */
  forFinding(target: string, branch: string | null, fingerprint: string): Correction | undefined {
    return this.inForce(target, branch).find((one) => one.fingerprint === fingerprint);
  }

  private _read(path: string): Correction[] {
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf-8')
      .split('\n')
      .map((line, i) => ({ line: line.trim(), at: i + 1 }))
      .filter(({ line }) => line.length > 0)
      .map(({ line, at }) => Correction.parse(line, `${path}:${at}`));
  }
}
