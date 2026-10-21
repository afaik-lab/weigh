import type { MemoryRecord } from '../memory/index.js';
import { claimInputSchema, claimMetadataSchema, type ClaimMetadata, type ClaimSource, type Kind } from './schema.js';

/** The confidence a claim gets when its writer offers none. */
const ASSUMED = 0.7;

/**
 * One thing that is true of a repository.
 *
 * Stored as a memory whose text is the statement — that is what a search has to
 * match against — with everything that makes it checkable in the metadata
 * beside it. The kind is prefixed onto the text as well, because recall is
 * semantic: "convention" in the sentence is what makes a question about house
 * style find house conventions.
 */
export class Claim {
  private constructor(
    readonly kind: Kind,
    readonly statement: string,
    readonly evidence: readonly string[],
    readonly confidence: number,
    readonly source: ClaimSource,
    readonly at: string,
    readonly commit: string | undefined,
    /** The store's own id, on a claim that was read back. */
    readonly id: string | undefined = undefined,
    /** Relevance, on a claim that came back from a search. */
    readonly score: number | undefined = undefined,
  ) {}

  /**
   * Validates what a writer supplied and fills in what it left out.
   *
   * Throws rather than coercing: this is the one gate between a priming agent
   * and the store, and a claim that is wrong about its own shape is the kind of
   * thing that is only noticed months later, in a review that reads strangely.
   */
  static parse(data: unknown, now: Date = new Date()): Claim {
    const parsed = claimInputSchema.safeParse(data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
      throw new Error(`not a context claim — ${issue?.message ?? 'unrecognised shape'}${where}`);
    }
    const { kind, statement, evidence, confidence, provenance } = parsed.data;
    return new Claim(
      kind,
      statement.trim(),
      evidence,
      confidence ?? ASSUMED,
      provenance?.source ?? 'priming',
      provenance?.at ?? now.toISOString(),
      provenance?.commit,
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
      Claim.statementOf(record.memory, meta.kind),
      meta.evidence,
      meta.confidence,
      meta.source,
      meta.at,
      meta.commit,
      record.id,
      record.score,
    );
  }

  /** The stored text, with the kind prefix taken back off. */
  private static statementOf(text: string, kind: Kind): string {
    const prefix = `${kind}: `;
    return text.startsWith(prefix) ? text.slice(prefix.length) : text;
  }

  /** What the store holds as the memory itself, and searches against. */
  text(): string {
    return `${this.kind}: ${this.statement}`;
  }

  metadata(): ClaimMetadata {
    return {
      nimbus: 'claim',
      kind: this.kind,
      evidence: [...this.evidence],
      confidence: this.confidence,
      source: this.source,
      ...(this.commit && { commit: this.commit }),
      at: this.at,
    };
  }

  toJSON(): Record<string, unknown> {
    return {
      ...(this.id && { id: this.id }),
      kind: this.kind,
      statement: this.statement,
      evidence: [...this.evidence],
      confidence: this.confidence,
      provenance: { source: this.source, ...(this.commit && { commit: this.commit }), at: this.at },
      ...(this.score !== undefined && { score: this.score }),
    };
  }

  /** One claim as `nimbus context` prints it. */
  describe(): string {
    const meta = [
      `confidence ${this.confidence.toFixed(2)}`,
      this.score !== undefined ? `score ${this.score.toFixed(3)}` : null,
      this.source,
      this.at.slice(0, 10),
    ]
      .filter(Boolean)
      .join(' · ');
    return [`• ${this.kind}  ${this.statement}`, `  ${meta}`, `  ${this.evidence.join(', ')}`].join('\n');
  }
}
