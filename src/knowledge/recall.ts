// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import PQueue from 'p-queue';
import { looksGenerated } from '../context.js';
import type { ChangedFile } from '../diff.js';
import { Scope } from '../memory/scope.js';
import { KnowledgeBlock } from './block.js';
import type { Claim } from './claim.js';
import { Recalled } from './recalled.js';
import type { Knowledge } from './store.js';

/**
 * The numbers the retrieval is tuned by.
 *
 * All of them provisional, and all of them settings, because this is a
 * retrieval design and a retrieval design is only as good as its measurements.
 * `weigh context recall` prints what each one lets through.
 */
export interface RecallLimits {
  /** Vector similarity a proximity hit needs. Below this it is noise with a score. */
  threshold: number;
  /** Claims per changed-file query. */
  perFile: number;
  /** Changed files queried by proximity, code first. */
  files: number;
  /** Proximity hits kept across the whole repository scope. */
  repoCap: number;
  /** Claims listed from user scope. */
  userCap: number;
  /** Repository claims enumerated for the always-injected and glob mechanisms. */
  scan: number;
  /** Characters of claims to inline. */
  budget: number;
}

/** The change the claims are being found for. */
export interface ChangeUnderReview {
  /**
   * The repository the claims are about: the user's checkout, not the
   * workspace, which in worktree mode is a disposable clone under the cache.
   */
  target: string;
  branch: string | null;
  files: readonly ChangedFile[];
}

/** Characters of hunk text that go into one proximity query. */
const QUERY_CHARS = 2_000;

/**
 * Paths whose size says little about what a change is about.
 *
 * Prose and data, by extension and by the handful of conventional names that
 * carry none. Not excluded — a claim can be about where the docs live — only
 * queried after the code.
 */
const PROSE_OR_DATA =
  /\.(md|mdx|markdown|rst|adoc|txt|json|jsonc|ya?ml|toml|ini|csv|tsv|svg)$|(^|\/)(LICENSE|NOTICE|CHANGELOG|AUTHORS|CODEOWNERS)$/i;

/**
 * Finds what Weigh knows that bears on one change.
 *
 * Four mechanisms, each matched to what it is good at:
 *
 * - **Always injected** — a claim marked `applies: ["*"]`. These are the rules
 *   of the house: a sentence each, a few dozen at most, and their whole purpose
 *   is to shape every judgement. You do not search for them, you post them on
 *   the wall.
 * - **Path matched** — a claim whose glob names a changed file. A guarantee,
 *   not a ranking: the glob is how a writer says "this governs these files",
 *   and a guarantee that competed with a similarity score would not be one.
 * - **Proximity, queried from the hunks** — the mechanism that earns the vector
 *   store. What carries meaning in a change is its code: the identifiers, the
 *   imports, the call sites. A hunk that adds a call to the Volvo API embeds
 *   next to "all Volvo API calls go through VolvoAuthService" because they
 *   share the concept, and no glob on the API package would have caught it.
 *   Queried per changed file rather than over the whole diff, which is a blur
 *   that matches nothing well — and queried from the code rather than the path,
 *   because "TypeScript files do not use semicolons" has almost nothing in
 *   common with the string `src/record/store.ts`.
 * - **Listed** — the thread on this branch, and user scope. Relevance plays no
 *   part in either: a correction must never be the eleventh most relevant and
 *   therefore absent, and user scope is small enough to read in full.
 *
 * Nothing here fails a review. Memory is an enhancement, so a backend that is
 * down costs the run its context and says so, exactly as recall does on the
 * prompt path.
 */
export class Recall {
  constructor(
    private readonly _knowledge: Knowledge,
    private readonly _limits: RecallLimits,
    private readonly _onWarn?: (message: string) => void,
  ) {}

  async for(change: ChangeUnderReview): Promise<Recalled> {
    const repo = new KnowledgeBlock(
      'This repository',
      'House rules, and what is recorded about the files in this change.',
      1,
    );
    const thread = new KnowledgeBlock(
      'This change',
      'What has already been said about the work on this branch.',
      0,
      { capped: false },
    );
    const reviewer = new KnowledgeBlock(
      'How you review',
      'What holds wherever this reviewer is working, repository or not.',
      2,
    );

    // Independent reads against three scopes, so they go out together.
    await Promise.all([this._repo(repo, change), this._thread(thread, change), this._reviewer(reviewer)]);

    return new Recalled([repo, thread, reviewer], this._limits.budget);
  }

  /** Repository scope: the house rules, the globs, then the proximity hits. */
  private async _repo(block: KnowledgeBlock, change: ChangeUnderReview): Promise<void> {
    const scope = Scope.repo(change.target);
    const known = await this._safe('what this repository is like', () =>
      this._knowledge.list(scope, this._limits.scan),
    );

    // A listing that came back full is a listing with more behind it, and the
    // two mechanisms below are guarantees — so say it rather than quietly
    // guaranteeing less than was asked for.
    if (known.length >= this._limits.scan) {
      this._onWarn?.(
        `read the first ${this._limits.scan} claims about this repository; there may be more (WEIGH_KNOWLEDGE_SCAN)`,
      );
    }

    for (const claim of known) {
      if (claim.isHouseRule) block.add(claim, 'always');
    }

    const paths = change.files.map((file) => file.path);
    for (const claim of known) {
      if (claim.isHouseRule) continue;
      const hit = paths.find((path) => claim.appliesTo(path));
      if (hit) block.add(claim, 'path', hit);
    }

    for (const near of await this._nearby(scope, change, block)) {
      block.add(near.claim, 'proximity', near.path);
    }
  }

  /**
   * The repository claims nearest the hunks, best first.
   *
   * Ranked across the whole scope and capped there, rather than per file: ten
   * files that all touch the same service should not each contribute their own
   * third-best match.
   */
  private async _nearby(
    scope: Scope,
    change: ChangeUnderReview,
    block: KnowledgeBlock,
  ): Promise<{ claim: Claim; path: string }[]> {
    const files = Recall._queryable(change.files, this._limits.files);
    // One search per file, a few at a time. Each failure is caught by _safe,
    // so addAll never rejects and one bad file costs only its own claims.
    const queue = new PQueue({ concurrency: Recall._PARALLEL });
    const found = await queue.addAll(
      files.map(
        (file) => () =>
          this._safe(`claims near ${file.path}`, () =>
            this._knowledge.search(Recall._query(file), scope, {
              topK: this._limits.perFile,
              threshold: this._limits.threshold,
            }),
          ),
      ),
    );

    const seen = new Set<string>();
    return files
      .flatMap((file, i) => (found[i] ?? []).map((claim) => ({ claim, path: file.path })))
      .filter(({ claim }) => {
        // The floor is applied here as well as passed to the backend. One of
        // the two adapters forwards it to a vector store and the other hands
        // it to a hosted API, and a floor that is only a request is not a
        // floor — this is the number `weigh context recall` is calibrated
        // against, so it has to mean the same thing on both. A hit with no
        // score at all is kept: that is a backend reporting nothing, not a
        // claim scoring zero.
        const close = Recall._closeness(claim);
        if (close !== undefined && close < this._limits.threshold) return false;
        const key = claim.id ?? claim.statement;
        // Deduped before the cap, not after: the same claim found by four
        // files must not spend four of the ten places.
        if (seen.has(key) || block.has(claim)) return false;
        seen.add(key);
        return true;
      })
      // Ranked by the number the floor reads. A blended score is scaled by
      // what else its own search found, so scores from two files' searches
      // do not compare, and the cap is taken across all of them.
      .sort((a, b) => (Recall._closeness(b.claim) ?? 0) - (Recall._closeness(a.claim) ?? 0))
      .slice(0, this._limits.repoCap);
  }

  /**
   * Target scope: the thread on this change, listed in full.
   *
   * Uncapped and unsearched. This is where a human's correction lives, and a
   * cosine score is a poor thing to stake "did the reviewer see that you said
   * this was deliberate" on.
   */
  private async _thread(block: KnowledgeBlock, change: ChangeUnderReview): Promise<void> {
    // A detached HEAD has no branch, and the thread is keyed to one: there is
    // nothing that makes a claim belong to this change rather than another.
    if (!change.branch) return;
    const scope = Scope.target(change.target, change.branch);
    for (const claim of await this._safe('what was said about this change', () => this._knowledge.list(scope))) {
      block.add(claim, 'listed');
    }
  }

  /**
   * User scope: small, and always in.
   *
   * Read wide and filtered here, because user scope is the one scope that
   * filters on nothing narrower than the user — a list at that scope answers
   * with every repository's claims as well, which would put another project's
   * conventions in front of this review under the heading of how you work.
   * What belongs in this block is what was written with no scope at all.
   */
  private async _reviewer(block: KnowledgeBlock): Promise<void> {
    const everything = await this._safe('how you review', () =>
      this._knowledge.list(Scope.user(), this._limits.scan),
    );
    const mine = everything.filter((claim) => !claim.scope);
    if (everything.length >= this._limits.scan && mine.length < this._limits.userCap) {
      this._onWarn?.(
        `read the first ${this._limits.scan} memories looking for what holds everywhere; there may be more (WEIGH_KNOWLEDGE_SCAN)`,
      );
    }
    for (const claim of mine.slice(0, this._limits.userCap)) block.add(claim, 'listed');
  }

  /**
   * The changed files worth embedding: code first, and the biggest change
   * within each group.
   *
   * A deleted file still carries signal — the code that went is as much a clue
   * to what this change is about as the code that arrived — but a binary has
   * nothing to embed and a lockfile embeds to nothing useful.
   *
   * Size alone would be the wrong order. A README rewritten in one sitting is
   * four hundred changed lines of prose that no claim is phrased in, and it
   * would take a query slot from the six-line change to the service the claims
   * are actually about. So the comparison by size happens inside a group and
   * never across one, and the files most likely to sit near a claim are the
   * ones that survive the cap.
   */
  private static _queryable(files: readonly ChangedFile[], cap: number): ChangedFile[] {
    return files
      .filter((file) => !file.binary && file.hunks.length > 0 && !looksGenerated(file.path))
      .sort((a, b) => Recall._group(a.path) - Recall._group(b.path) || Recall._churn(b) - Recall._churn(a))
      .slice(0, cap);
  }

  /**
   * How close a hit is in meaning, as the floor reads it.
   *
   * The vector similarity where the backend reports it. mem0's score is not
   * one: it adds keyword and entity matches to the similarity and divides by
   * the most those could sum to, so one pair scored 0.92 in one store and 0.49
   * in another. mem0 filters its own threshold on the similarity, so a floor
   * on the score here dropped hits mem0 had let through. The score is the
   * fallback for a backend that reports nothing else.
   */
  private static _closeness(claim: Claim): number | undefined {
    return claim.similarity ?? claim.score;
  }

  /** 0 for code, 1 for the prose and data around it. */
  private static _group(path: string): number {
    return PROSE_OR_DATA.test(path) ? 1 : 0;
  }

  /** How much of the file this change touched. */
  private static _churn(file: ChangedFile): number {
    return file.additions + file.deletions;
  }

  /**
   * One file's change as a query.
   *
   * Diff markers and hunk headers come off: `@@ -1,7 +1,9 @@` is noise in an
   * embedding, and a leading `+` makes two copies of the same line of code look
   * like two different strings. The path leads, because it is weak signal that
   * costs nothing beside the code.
   */
  private static _query(file: ChangedFile): string {
    const lines: string[] = [];
    for (const hunk of file.hunks) {
      for (const line of hunk.text.split('\n')) {
        if (line.startsWith('@@') || line.startsWith('+++') || line.startsWith('---')) continue;
        const code = line.replace(/^[+\- ]/, '').trim();
        if (code) lines.push(code);
      }
    }
    return [file.path, ...lines].join('\n').slice(0, QUERY_CHARS);
  }

  /** How many searches a recall has in flight at once. */
  private static readonly _PARALLEL = 8;

  /** A read that costs the review its context rather than its run. */
  private async _safe(what: string, read: () => Promise<Claim[]>): Promise<Claim[]> {
    try {
      return await read();
    } catch (err: any) {
      this._onWarn?.(`could not recall ${what} — ${err?.message ?? err}`);
      return [];
    }
  }
}
