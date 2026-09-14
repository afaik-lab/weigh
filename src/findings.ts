import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { z } from 'zod';
import { confine } from './tools/root.js';

/**
 * What a review produces, and how a finding recognises itself later.
 *
 * Everything downstream keys off this: within-run dedupe, "still open or
 * fixed" across runs, and corrections that must suppress a finding the next
 * time it appears. So a finding needs an identity that survives the code
 * moving, which a file-and-line pair does not — one commit on the base branch
 * and every line number is wrong.
 */
export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'nit'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** Most severe first, for ranking and for a confidence floor by severity. */
export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  nit: 4,
};

export const CATEGORIES = [
  'correctness',
  'security',
  'performance',
  'concurrency',
  'error-handling',
  'api-contract',
  'testing',
  'maintainability',
  'style',
] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * A claim's grounds: a place in the head tree, and what was there when the
 * claim was made. The snippet is what lets a later run tell "the code still
 * says this" from "someone changed it underneath the finding".
 */
export const evidenceSchema = z.object({
  path: z.string().describe('Path in the repository under review'),
  line: z.number().int().positive().describe('Line number in the head tree'),
  snippet: z.string().describe('The line as it reads now — quote it exactly'),
});
export type Evidence = z.infer<typeof evidenceSchema>;

/**
 * The shape the model is required to return.
 *
 * No id and no fingerprint: those are computed by Finding from its location and
 * the code there, never asserted by the model. A model-chosen identifier would
 * change with its wording, which is exactly what the fingerprint exists to
 * survive.
 */
export const reportedFindingSchema = z.object({
  severity: z.enum(SEVERITIES),
  category: z.enum(CATEGORIES),
  title: z.string().min(1).describe('One line, specific: what is wrong, not what to do'),
  body: z.string().min(1).describe('The argument, and why it matters here'),
  path: z.string().describe('File the finding is about'),
  line: z.number().int().positive().describe('Line in the head tree the finding anchors to'),
  evidence: z.array(evidenceSchema).describe('Code this claim rests on. Cite it or drop the claim.'),
  confidence: z.number().min(0).max(1).describe('How sure you are, 0 to 1'),
  suggestion: z.string().optional().describe('A concrete patch, when there is an obvious one'),
});
export type ReportedFinding = z.infer<typeof reportedFindingSchema>;

/** What the review recommends, mildest first. */
export const VERDICTS = ['approve', 'needs_work', 'block'] as const;
export type VerdictLevel = (typeof VERDICTS)[number];

export const reviewOutputSchema = z.object({
  findings: z.array(reportedFindingSchema),
  summary: z.string().describe('Two or three sentences on the change as a whole'),
  verdict: z
    .enum(VERDICTS)
    .optional()
    .describe('block: do not merge as is. needs_work: real problems, none dangerous. approve: nothing to fix.'),
});
export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

/**
 * The review's recommendation, and the floor its own findings put under it.
 *
 * Asked for rather than computed, because whether a change should ship is a
 * judgement about consequence and the model has the context a rule does not.
 * But a recommendation that contradicts the findings beneath it is worse than
 * no recommendation at all — nobody can act on "approve" printed above a
 * critical — so the findings set a floor the answer is raised to.
 *
 * Optional in the schema on purpose. A missing recommendation is derived from
 * the findings; it is never the reason an otherwise complete review is thrown
 * away.
 */
export class Verdict {
  private constructor(
    readonly level: VerdictLevel,
    /** What the model said, when it said anything. */
    readonly reported: VerdictLevel | undefined,
  ) {}

  static from(reported: VerdictLevel | undefined, findings: FindingSet): Verdict {
    const floor = Verdict._floor(findings);
    if (!reported) return new Verdict(floor, undefined);
    const level = VERDICTS.indexOf(reported) >= VERDICTS.indexOf(floor) ? reported : floor;
    return new Verdict(level, reported);
  }

  /** The mildest recommendation the findings themselves can support. */
  private static _floor(findings: FindingSet): VerdictLevel {
    let floor: VerdictLevel = 'approve';
    for (const finding of findings) {
      if (finding.severity === 'critical' || finding.severity === 'high') return 'block';
      if (finding.severity === 'medium') floor = 'needs_work';
    }
    return floor;
  }

  /** True when the findings overruled a softer answer. */
  get raised(): boolean {
    return this.reported !== undefined && this.reported !== this.level;
  }

  get label(): string {
    return this.level === 'needs_work' ? 'NEEDS WORK' : this.level.toUpperCase();
  }

  toJSON(): Record<string, unknown> {
    return { level: this.level, ...(this.reported && { reported: this.reported }), raised: this.raised };
  }
}

/** Where a finding's anchor text is read from. */
export interface FileSource {
  read(path: string): string | null;
}

/** Reads from a checkout, refusing anything outside it. */
export class WorkspaceFiles implements FileSource {
  constructor(private readonly root: string) {}

  read(path: string): string | null {
    const target = confine(this.root, path);
    if (!target.ok) return null;
    try {
      return readFileSync(target.path, 'utf-8');
    } catch {
      return null;
    }
  }
}

/** A FileSource backed by content already in hand — parsing a stored review. */
export class StaticFiles implements FileSource {
  constructor(private readonly files: Record<string, string>) {}

  read(path: string): string | null {
    return this.files[path] ?? null;
  }
}

/**
 * The code a finding is pinned to, and the source of its identity.
 *
 * One line where that line says something, widened upward when it does not —
 * a finding anchored to `}` would otherwise share an identity with every other
 * closing brace in the file. Widening upward rather than in both directions
 * keeps the anchor stable when the code below it changes, which is the more
 * common edit.
 */
export class CodeAnchor {
  private constructor(readonly text: string) {}

  /**
   * Collapses formatting so a reformat does not read as a different anchor.
   *
   * Deliberately language-agnostic: stripping comments or normalising syntax
   * would need a parser per language, and the gain is small next to the cost
   * of being wrong about a language we guessed at.
   */
  static normalise(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
  }

  /** A line carrying too little to identify anything. */
  private static _trivial(text: string): boolean {
    return CodeAnchor.normalise(text).length < 12;
  }

  static at(content: string, line: number): CodeAnchor {
    const lines = content.split('\n');
    const index = line - 1;
    if (index < 0 || index >= lines.length) return new CodeAnchor('');

    const parts = [lines[index]!];
    for (let i = index - 1; i >= 0 && CodeAnchor._trivial(parts.join(' ')); i--) {
      if (CodeAnchor.normalise(lines[i]!) === '') continue;
      parts.unshift(lines[i]!);
    }
    return new CodeAnchor(CodeAnchor.normalise(parts.join(' ')));
  }

  /** For a finding whose file cannot be read; its own words are all we have. */
  static of(text: string): CodeAnchor {
    return new CodeAnchor(CodeAnchor.normalise(text));
  }

  get isEmpty(): boolean {
    return this.text === '';
  }

  /**
   * Identity for a claim: where it is, what the code there says, and what kind
   * of claim it is.
   *
   * The line number is deliberately absent — including it would mean a finding
   * stops recognising itself the moment anything above it is edited, and "have
   * I already said this" is the question the whole memory design rests on.
   *
   * The model's wording is absent too, for the same reason in reverse: the
   * same defect described in two different runs must produce one identity, and
   * no model phrases a sentence the same way twice.
   *
   * The cost is that two genuinely different findings of the same category on
   * the same code collapse into one. That is the right way to be wrong: a
   * merged pair loses a finding once, while a split pair reports the same
   * thing forever.
   */
  fingerprint(path: string, category: string): string {
    return createHash('sha256')
      .update([path, this.text, category].join(' '))
      .digest('hex')
      .slice(0, 16);
  }

  toString(): string {
    return this.text;
  }
}

/** One thing a review has to say, and the evidence it rests on. */
export class Finding {
  readonly id: string;
  readonly anchor: CodeAnchor;

  readonly severity: Severity;
  readonly category: Category;
  readonly title: string;
  readonly body: string;
  readonly path: string;
  readonly line: number;
  readonly evidence: readonly Evidence[];
  readonly confidence: number;
  readonly suggestion: string | undefined;

  constructor(reported: ReportedFinding, anchor: CodeAnchor) {
    this.severity = reported.severity;
    this.category = reported.category;
    this.title = reported.title;
    this.body = reported.body;
    this.path = reported.path;
    this.line = reported.line;
    this.evidence = reported.evidence;
    this.confidence = reported.confidence;
    this.suggestion = reported.suggestion;

    this.anchor = anchor;
    this.id = anchor.fingerprint(this.path, this.category);
  }

  /** Anchors a reported finding to the code it is about. */
  static from(reported: ReportedFinding, files: FileSource): Finding {
    const content = files.read(reported.path);
    // A finding citing a file we cannot read still needs an identity; fall
    // back to its own title so it is at least stable within the run.
    const anchor = content ? CodeAnchor.at(content, reported.line) : CodeAnchor.of(reported.title);
    return new Finding(reported, anchor);
  }

  get rank(): number {
    return SEVERITY_ORDER[this.severity];
  }

  isSameAs(other: Finding): boolean {
    return this.id === other.id;
  }

  /** True when this is the better statement of a finding both describe. */
  supersedes(other: Finding): boolean {
    if (this.rank !== other.rank) return this.rank < other.rank;
    return this.confidence > other.confidence;
  }

  /** Ordering for output: severity, then confidence, then location. */
  compare(other: Finding): number {
    return (
      this.rank - other.rank ||
      other.confidence - this.confidence ||
      this.path.localeCompare(other.path) ||
      this.line - other.line
    );
  }

  toJSON(): ReportedFinding & { id: string; anchor: string } {
    return {
      id: this.id,
      severity: this.severity,
      category: this.category,
      title: this.title,
      body: this.body,
      path: this.path,
      line: this.line,
      evidence: [...this.evidence],
      confidence: this.confidence,
      ...(this.suggestion !== undefined && { suggestion: this.suggestion }),
      anchor: this.anchor.text,
    };
  }
}

/** The findings from one review, and the operations that only make sense over all of them. */
export class FindingSet implements Iterable<Finding> {
  constructor(private readonly findings: readonly Finding[] = []) {}

  static from(reported: readonly ReportedFinding[], files: FileSource): FindingSet {
    return new FindingSet(reported.map((r) => Finding.from(r, files)));
  }

  get size(): number {
    return this.findings.length;
  }

  get isEmpty(): boolean {
    return this.findings.length === 0;
  }

  [Symbol.iterator](): Iterator<Finding> {
    return this.findings[Symbol.iterator]();
  }

  /**
   * One finding per identity, keeping the most serious statement of it.
   *
   * A single loop can still report the same defect twice — once where it is
   * introduced and once where it is called.
   */
  deduped(): FindingSet {
    const best = new Map<string, Finding>();
    for (const finding of this.findings) {
      const existing = best.get(finding.id);
      if (!existing || finding.supersedes(existing)) best.set(finding.id, finding);
    }
    return new FindingSet([...best.values()]);
  }

  /** Drops anything the reviewer is not sure enough about to be worth saying. */
  atLeastConfident(floor: number): FindingSet {
    return new FindingSet(this.findings.filter((f) => f.confidence >= floor));
  }

  ranked(): Finding[] {
    return [...this.findings].sort((a, b) => a.compare(b));
  }

  /** Ranked, and grouped for output that leads with what matters. */
  bySeverity(): Map<Severity, Finding[]> {
    const groups = new Map<Severity, Finding[]>();
    for (const finding of this.ranked()) {
      const group = groups.get(finding.severity);
      if (group) group.push(finding);
      else groups.set(finding.severity, [finding]);
    }
    return groups;
  }

  toJSON(): ReturnType<Finding['toJSON']>[] {
    return this.ranked().map((f) => f.toJSON());
  }
}
