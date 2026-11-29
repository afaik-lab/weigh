// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MemoryRecord } from '../memory/index.js';
import { claimInputSchema, claimMetadataSchema, type ClaimMetadata, type ClaimSource, type Kind } from './schema.js';

/** The confidence a claim gets when its writer offers none. */
const ASSUMED = 0.7;

/** `applies` marker for a claim that holds everywhere in the repository. */
const EVERYWHERE = '*';

/**
 * One thing that is true of a repository.
 *
 * Stored as a memory whose text is what a search has to match against, with
 * everything that makes it checkable in the metadata beside it. The text is
 * therefore built for retrieval rather than for reading: the statement, the
 * kind, and the paths the claim cites, because a change's meaning lives in its
 * code and its files rather than in prose about them. The statement is read
 * back out of the metadata, which leaves the text free to be tuned.
 */
export class Claim {
  /** Compiled `applies` globs, built once per claim and only if asked for. */
  private _globs: RegExp[] | undefined;

  private constructor(
    readonly kind: Kind,
    readonly statement: string,
    readonly evidence: readonly string[],
    /**
     * Globs this claim governs, or `['*']` for a rule of the house.
     *
     * Empty is the common case and means "found by similarity alone". The
     * marker is deliberate rather than a default because unglobbed-means-always
     * does not survive a store with a few hundred claims in it — while a writer
     * who forgets the marker still gets found by proximity, which is a claim
     * arriving late rather than a claim going missing.
     */
    readonly applies: readonly string[],
    readonly confidence: number,
    readonly source: ClaimSource,
    readonly at: string,
    readonly commit: string | undefined,
    /** The store's own id, on a claim that was read back. */
    readonly id: string | undefined = undefined,
    /** Relevance, on a claim that came back from a search. */
    readonly score: number | undefined = undefined,
    /**
     * The scope it was stored under, on a claim that was read back.
     *
     * Absent means it was written with no scope at all — what holds wherever
     * this reviewer is working. Kept because a read at user scope filters on
     * the user and nothing narrower, so it answers with every repository's
     * claims too, and only the record itself says which it is.
     */
    readonly scope: string | undefined = undefined,
    /** When the claim was last found to still hold, and at which commit. */
    readonly verified: { commit: string; at: string } | undefined = undefined,
    /**
     * How close it is in meaning alone, on a claim that came back from a
     * search, when the backend says. `score` may blend in keyword matches and
     * is scaled by what else the search found, so it cannot be held to a fixed
     * floor; this can.
     */
    readonly similarity: number | undefined = undefined,
  ) {}

  /**
   * Validates what a writer supplied and fills in what it left out.
   *
   * Throws rather than coercing: this is the one gate between a priming agent
   * and the store, and a claim that is wrong about its own shape is the kind of
   * thing that is only noticed months later, in a review that reads strangely.
   *
   * `head` is the commit the repository was at when the claim was written,
   * used when the writer names none. It is what tells a claim that went stale
   * from one that never held: the code it cites can be read at that commit.
   */
  static parse(data: unknown, now: Date = new Date(), head?: string): Claim {
    const parsed = claimInputSchema.safeParse(data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
      throw new Error(`not a context claim — ${issue?.message ?? 'unrecognised shape'}${where}`);
    }
    const { kind, statement, evidence, applies, confidence, provenance } = parsed.data;
    return new Claim(
      kind,
      statement.trim(),
      evidence,
      applies ?? [],
      confidence ?? ASSUMED,
      provenance?.source ?? 'priming',
      provenance?.at ?? now.toISOString(),
      provenance?.commit ?? head,
    );
  }

  /**
   * A stored memory read back as a claim, or nothing when it is not one.
   *
   * The store holds more than claims — the prompt path has been writing
   * whatever it learned about its user into the same backend — so the metadata
   * carries a marker and anything without it is left alone rather than
   * guessed at.
   */
  static fromRecord(record: MemoryRecord): Claim | undefined {
    const parsed = claimMetadataSchema.safeParse(record.metadata);
    if (!parsed.success) return undefined;
    const meta = parsed.data;
    return new Claim(
      meta.kind,
      meta.statement ?? Claim.statementOf(record.memory, meta.kind),
      meta.evidence,
      meta.applies ?? [],
      meta.confidence,
      meta.source,
      meta.at,
      meta.commit,
      record.id,
      record.score,
      record.runId,
      meta.verified,
      record.similarity,
    );
  }

  /**
   * This claim, found to still hold at `commit`.
   *
   * What a refresh records about a claim it read again and kept, so the next
   * refresh does not read it again unless its files change after this.
   */
  verifiedAt(commit: string, now: Date = new Date()): Claim {
    return new Claim(
      this.kind,
      this.statement,
      this.evidence,
      this.applies,
      this.confidence,
      this.source,
      this.at,
      this.commit,
      this.id,
      this.score,
      this.scope,
      { commit, at: now.toISOString() },
      this.similarity,
    );
  }

  /**
   * The commit this claim was last known to hold at: when it was last
   * verified, else when it was written. A change to its files after this is
   * what makes it worth reading again.
   */
  get knownAt(): string | undefined {
    return this.verified?.commit ?? this.commit;
  }

  /** The files the evidence cites, without their line ranges. */
  get cites(): string[] {
    return [...new Set(this.evidence.map((one) => one.replace(/:\d+(?:-\d+)?$/, '')).filter(Boolean))];
  }

  /**
   * Whether this claim is about anything under `prefix`, a path relative to
   * the repository root.
   *
   * It is when it cites a file there, or when one of its globs could match a
   * file there. A glob is compared by its literal head, the part before the
   * first wildcard: `src/**` is about `src/knowledge`, and so is a house rule,
   * which is about everything.
   */
  touches(prefix: string): boolean {
    const under = Claim._normalise(prefix);
    if (!under) return true;
    const overlaps = (path: string) =>
      path === under || path.startsWith(`${under}/`) || under.startsWith(`${path}/`) || path === '';
    if (this.cites.some((path) => path === under || path.startsWith(`${under}/`))) return true;
    return this.applies.some((glob) => overlaps(Claim._literalHead(glob)));
  }

  private static _normalise(path: string): string {
    const trimmed = path.replace(/^\.\/+/, '');
    // A loop rather than /\/+$/, which rescans from every slash of a path
    // full of them that does not end in one.
    let end = trimmed.length;
    while (end > 0 && trimmed[end - 1] === '/') end--;
    return trimmed.slice(0, end);
  }

  /** `src/knowledge/**` → `src/knowledge`; `*` → ``. */
  private static _literalHead(glob: string): string {
    const parts: string[] = [];
    for (const part of glob.split('/')) {
      if (/[*?{[]/.test(part)) break;
      parts.push(part);
    }
    return parts.join('/');
  }

  /**
   * The statement recovered from the stored text, for a record written before
   * the statement was kept in the metadata. Takes the first line and strips the
   * kind prefix; the evidence paths below it are not part of the sentence.
   */
  private static statementOf(text: string, kind: Kind): string {
    const first = text.split('\n')[0] ?? text;
    const prefix = `${kind}: `;
    return first.startsWith(prefix) ? first.slice(prefix.length) : first;
  }

  /** A rule of the house: in every review of this repository, unsearched. */
  get isHouseRule(): boolean {
    return this.applies.includes(EVERYWHERE);
  }

  /**
   * Whether this claim governs a path.
   *
   * A guarantee rather than a ranking: a claim whose glob names the file under
   * review reaches the review whatever a similarity score would have said
   * about it. A double star crosses directories, a single one and `?` do not,
   * and `{a,b}` is expanded — enough to write a glob over nested TypeScript
   * sources and no more.
   */
  appliesTo(path: string): boolean {
    if (this.isHouseRule) return true;
    this._globs ??= this.applies.flatMap((glob) => Claim._expand(glob)).map((glob) => Claim._pattern(glob));
    return this._globs.some((rx) => rx.test(path));
  }

  /** `a/{b,c}.ts` as the two globs it stands for. */
  private static _expand(glob: string): string[] {
    const open = glob.indexOf('{');
    const close = open === -1 ? -1 : glob.indexOf('}', open);
    if (open === -1 || close === -1) return [glob];
    const head = glob.slice(0, open);
    const tail = glob.slice(close + 1);
    return glob
      .slice(open + 1, close)
      .split(',')
      .flatMap((one) => Claim._expand(`${head}${one.trim()}${tail}`));
  }

  private static _pattern(glob: string): RegExp {
    let out = '';
    for (let i = 0; i < glob.length; i++) {
      const char = glob[i]!;
      if (char === '*') {
        if (glob[i + 1] === '*') {
          // A double star followed by a slash matches no directories as well
          // as many, so a glob over src covers a file directly in src — which
          // is what anyone writing it meant.
          if (glob[i + 2] === '/') {
            out += '(?:.*/)?';
            i += 2;
          } else {
            out += '.*';
            i += 1;
          }
        } else {
          out += '[^/]*';
        }
      } else if (char === '?') {
        out += '[^/]';
      } else {
        out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      }
    }
    return new RegExp(`^${out}$`);
  }

  /**
   * What the store holds as the memory itself, and embeds.
   *
   * The paths are here because this string is the only part of a claim a
   * vector search can see. A claim about an auth service embeds closer to a
   * hunk that touches auth files when the file names travel with the sentence,
   * and nothing is lost by it: the statement is read back from the metadata.
   */
  text(): string {
    return [`${this.kind}: ${this.statement}`, this.cites.join(' ')].filter(Boolean).join('\n');
  }

  metadata(): ClaimMetadata {
    return {
      weigh: 'claim',
      kind: this.kind,
      statement: this.statement,
      evidence: [...this.evidence],
      ...(this.applies.length && { applies: [...this.applies] }),
      confidence: this.confidence,
      source: this.source,
      ...(this.commit && { commit: this.commit }),
      at: this.at,
      ...(this.verified && { verified: { ...this.verified } }),
    };
  }

  toJSON(): Record<string, unknown> {
    return {
      ...(this.id && { id: this.id }),
      kind: this.kind,
      statement: this.statement,
      evidence: [...this.evidence],
      ...(this.applies.length && { applies: [...this.applies] }),
      confidence: this.confidence,
      provenance: { source: this.source, ...(this.commit && { commit: this.commit }), at: this.at },
      ...(this.verified && { verified: { ...this.verified } }),
      ...(this.score !== undefined && { score: this.score }),
      ...(this.similarity !== undefined && { similarity: this.similarity }),
    };
  }

  /** One claim as `weigh context` prints it. */
  describe(): string {
    const meta = [
      this.id ? `id ${this.id}` : null,
      `confidence ${this.confidence.toFixed(2)}`,
      this.score !== undefined ? `score ${this.score.toFixed(3)}` : null,
      this.applies.length ? `applies ${this.applies.join(' ')}` : null,
      this.source,
      this.at.slice(0, 10),
    ]
      .filter(Boolean)
      .join(' · ');
    return [`• ${this.kind}  ${this.statement}`, `  ${meta}`, `  ${this.evidence.join(', ')}`].join('\n');
  }
}
