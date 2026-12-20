// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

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
  // Nullable rather than optional, and the same for `verdict` below. OpenAI's
  // strict json_schema mode requires every property to appear in `required`,
  // and rejects the whole request otherwise — measured: every openai/* model
  // returns invalid_json_schema for a schema with an optional key, while
  // Anthropic and Google accept it. An optional field silently cost us the
  // structured-output channel on a third of the catalogue.
  suggestion: z.string().nullish().describe('A concrete patch, or null when there is no obvious one'),
});
export type ReportedFinding = z.infer<typeof reportedFindingSchema>;

/** What the review recommends, mildest first. */
export const VERDICTS = ['approve', 'needs_work', 'block'] as const;
export type VerdictLevel = (typeof VERDICTS)[number];

/**
 * A verdict as `Verdict.toJSON` wrote it.
 *
 * Two shapes, because an unfinished review has no level: see `toJSON`. The
 * incomplete one comes first, since a complete verdict from an older build may
 * not say `complete` at all.
 */
const storedVerdictSchema = z.union([
  z.object({ complete: z.literal(false), floor: z.enum(VERDICTS) }),
  z.object({
    level: z.enum(VERDICTS),
    reported: z.enum(VERDICTS).optional(),
    loweredFrom: z.enum(VERDICTS).optional(),
  }),
]);

export const reviewOutputSchema = z.object({
  findings: z.array(reportedFindingSchema),
  summary: z.string().describe('Two or three sentences on the change as a whole'),
  verdict: z
    .enum(VERDICTS)
    .nullish()
    .describe(
      'block: do not merge as is. needs_work: wrong behaviour to fix first, none dangerous. approve: nothing to fix, or only low and nit findings.',
    ),
});
export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

/**
 * What the refute pass may say about one finding: keep it, or kill it and name
 * what kills it.
 *
 * A ruling rather than a verdict, though `Verdict` further down is the nearer
 * word — that one is the review's single recommendation about the whole
 * change, and this is one answer about one finding. Two things under one name
 * would be confused at every call site that holds both.
 *
 * The refuter rules on findings it was handed and does nothing else. It cannot
 * introduce a finding, reword one, or move its severity, because the schema
 * gives it nowhere to put any of that. A second pass that could edit findings
 * would be a second reviewer, and a second reviewer would need refuting too.
 */
export const DECISIONS = ['keep', 'drop'] as const;
export type Decision = (typeof DECISIONS)[number];

/**
 * The only reasons a finding is allowed to die.
 *
 * Narrow on purpose, and the narrowness is the whole design. "I am not
 * convinced" is not on this list: a refuter that may drop what it merely
 * doubts will drop real findings, and a real finding dropped here leaves no
 * trace in the review — the run reads cleaner, not broken. So a kill has to
 * point at something outside the finding that contradicts it.
 *
 * `code` — the refuter re-read the file and it does not say what the finding
 * says it says. The strongest ground, and the only one available before the
 * corrections land.
 *
 * `convention` — the code is deliberate and the repository does it this way
 * throughout; the finding is a disagreement about house style wearing a
 * defect's clothes.
 *
 * `corrected` — a human already ruled on this same fingerprint, as `incorrect`
 * or as `intentional`. Those two alone. `wont-fix` and `out-of-scope` are
 * acknowledgements that the defect is real and was deprioritised, and a
 * refuter that accepted them would be learning to stop mentioning known bugs.
 */
export const GROUNDS = ['code', 'convention', 'corrected'] as const;
export type Ground = (typeof GROUNDS)[number];

export const rulingSchema = z.object({
  // The join key, and the reason this schema can stay this small. It is
  // `Finding.id` — the fingerprint — named for what it is here rather than
  // `id`, because a field called `id` in a model's answer is an invitation to
  // invent one, and `reportedFindingSchema` above withholds that field for
  // exactly that reason.
  fingerprint: z.string().describe('The id of the finding being ruled on, copied exactly'),
  decision: z.enum(DECISIONS).describe('drop only when one of the grounds applies; otherwise keep'),
  // Nullable rather than optional, as `suggestion` above and for the same
  // reason. Null is the honest answer for a keep: a kill must be justified,
  // a keep need not be.
  ground: z.enum(GROUNDS).nullish().describe('What kills it. Null when keeping.'),
  reason: z
    .string()
    .nullish()
    .describe('One line a human can check the ground against. Null when keeping.'),
});
export type Ruling = z.infer<typeof rulingSchema>;

/**
 * A ruling per finding, and nothing else.
 *
 * No summary and no verdict: the refuter has seen the findings, not the
 * change, and anything it said about the change as a whole would be a
 * confident opinion formed from a list of complaints about it.
 *
 * A drop that arrives with no ground is not rejected here — parsing stays
 * lenient, as it does for the review. It is read as a keep instead, which is
 * where the pass fails safe, and that belongs in the refuter rather than in a
 * parser that can only throw the batch away.
 */
export const refuteOutputSchema = z.object({
  rulings: z.array(rulingSchema).describe('One per finding you were given, in any order'),
});
export type RefuteOutput = z.infer<typeof refuteOutputSchema>;

/**
 * The schema as a provider's strict mode requires it.
 *
 * OpenAI rejects a json_schema whose `required` omits any property —
 * measured, every `openai/*` model answers `invalid_json_schema` for a schema
 * with an optional key, while Anthropic and Google accept it. So the request
 * lists every key as required, and a key Weigh does not insist on is nullable
 * instead: the model must mention it, and `null` is a permitted answer.
 *
 * Strict mode asks for two things of every object, and this sets both rather
 * than inheriting one of them from whatever zod happens to emit: each property
 * listed in `required`, and `additionalProperties: false`. zod 4.6.2 already
 * writes the second, so today the line changes nothing — which is the point.
 * A schema that satisfies the contract by coincidence fails silently the day
 * the coincidence ends, and the failure is a 400 that costs the channel
 * without saying so.
 *
 * `$schema` goes: it is metadata about the document, not part of it, and no
 * provider asks for it. What stays is every constraint that carries meaning —
 * `minLength`, `maximum` and the rest are measured as accepted, and dropping
 * them to be safe would trade real validation for imagined portability.
 *
 * Parsing stays separate and stays lenient. A model that omits a key entirely
 * still had its review read — losing a complete review over a missing
 * `verdict` would be a worse failure than the one this fixes.
 */
export function strictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;

  const tighten = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(tighten);
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    // Keyed off `properties` rather than `type`, so a node that describes an
    // object without saying so is still tightened.
    const properties = obj.properties;
    if (properties && typeof properties === 'object') {
      obj.required = Object.keys(properties);
      obj.additionalProperties = false;
    }
    Object.values(obj).forEach(tighten);
  };
  tighten(json);
  return json;
}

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
    /**
     * Whether the review that produced it ran to the end.
     *
     * A run stopped by its ceilings has findings, but not the absence of the
     * ones it never looked for — and `approve` asserts exactly that absence.
     * Reporting an unfinished run as an approval is the single worst thing
     * this tool could do, so an incomplete verdict says so in place of its
     * level rather than beside it.
     */
    readonly complete: boolean = true,
    /**
     * The level this one came down from, when a refute pass undercut it.
     *
     * The previous *level*, not the model's answer — they are only the same
     * thing when the model was never overruled. A verdict can be lowered from
     * `block` and still be above what the model reported, and a boolean here
     * forced the renderer to name `reported` as the origin, which in that
     * case is the wrong end of the move.
     */
    readonly loweredFrom: VerdictLevel | undefined = undefined,
  ) {}

  static from(reported: VerdictLevel | null | undefined, findings: FindingSet): Verdict {
    const floor = Verdict._floor(findings);
    if (reported == null) return new Verdict(floor, undefined);
    const level = VERDICTS.indexOf(reported) >= VERDICTS.indexOf(floor) ? reported : floor;
    return new Verdict(level, reported);
  }

  /**
   * The verdict of a review that did not finish.
   *
   * Findings it did reach still count — they are true whatever stopped the
   * run — so the level is their floor. What is withheld is the claim that
   * nothing else is there.
   */
  static stopped(findings: FindingSet): Verdict {
    return new Verdict(Verdict._floor(findings), undefined, false);
  }

  /**
   * A verdict read back from a stored review.
   *
   * Taken as written, not re-judged. The findings may have been edited since,
   * but the recommendation is what the run said, and a report printed again
   * has to say the same thing.
   */
  static fromJSON(json: unknown): Verdict {
    const parsed = storedVerdictSchema.safeParse(json);
    if (!parsed.success) throw new Error('not a stored verdict: it has neither a level nor a floor');
    const stored = parsed.data;
    if ('floor' in stored) return new Verdict(stored.floor, undefined, false);
    return new Verdict(stored.level, stored.reported, true, stored.loweredFrom);
  }

  /**
   * The recommendation, re-judged once a refute pass has taken findings away.
   *
   * What moves is the floor, and only the floor. A dropped finding stops
   * compelling a level it used to compel, in exactly the way the floor exists
   * to compel it in the first place — leaving `BLOCK` standing on a finding
   * the report lists as dropped is as unusable as `APPROVE · 1 critical`, and
   * worse in one respect: it is the answer a gate acts on.
   *
   * What does not move is the model's own answer. `Verdict.from` is applied
   * again rather than the bare floor taken, so a reviewer that said `block`
   * still says `block` after the pass. That is deliberate, and it is where
   * the refuter's authority stops: it rules on findings, it has not seen the
   * change, and by its own instructions it never formed a view about whether
   * the change should ship. A second pass may take the findings out from
   * under a recommendation; it may not overturn one, and it must never be
   * able to manufacture an approval.
   *
   * A level the model chose above its own floor is left alone entirely —
   * nothing that was dropped is what it rested on.
   */
  afterRefute(before: FindingSet, after: FindingSet): Verdict {
    if (Verdict._floor(before) !== this.level) return this;
    const rejudged = Verdict.from(this.reported, after);
    if (rejudged.level === this.level) return this;
    return new Verdict(rejudged.level, this.reported, this.complete, this.level);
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

  /**
   * True when the findings overruled a softer answer.
   *
   * Unaffected by a refute pass, and the two can hold at once: a verdict
   * lowered from `block` to `needs_work` is still above a model that said
   * `approve`, and both facts are worth a line. `level` is never below
   * `reported` — `from` only ever raises — so a disagreement between them is
   * always this one.
   */
  get raised(): boolean {
    return this.reported !== undefined && this.reported !== this.level;
  }

  /** True when a refute pass took away what the level rested on. */
  get lowered(): boolean {
    return this.loweredFrom !== undefined;
  }

  get label(): string {
    if (!this.complete) return 'INCOMPLETE';
    return this.level === 'needs_work' ? 'NEEDS WORK' : this.level.toUpperCase();
  }

  /**
   * `level` is absent when the review did not finish.
   *
   * Deliberately absent rather than present-and-qualified. A consumer writing
   * `verdict.level === 'approve'` is the obvious way to gate on this, and an
   * unfinished run whose findings floor happens to be `approve` would sail
   * through it. Omitted, that check is falsy and the gate holds; `floor` still
   * carries what the findings support, for anyone who wants it.
   */
  toJSON(): Record<string, unknown> {
    if (!this.complete) return { complete: false, floor: this.level, raised: false };
    return {
      level: this.level,
      ...(this.reported && { reported: this.reported }),
      raised: this.raised,
      // Present always, like `raised`, because an absent key is read as false
      // by some consumers and as unknown by others. `loweredFrom` comes with
      // it when there is one: the level it came down from is the fact, and it
      // is not derivable from `reported`.
      lowered: this.lowered,
      ...(this.loweredFrom && { loweredFrom: this.loweredFrom }),
      complete: true,
    };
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
    this.suggestion = reported.suggestion ?? undefined;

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
      suggestion: this.suggestion ?? null,
      anchor: this.anchor.text,
    };
  }
}

/**
 * A suppression as `--json` carries it.
 *
 * Declared rather than left as an anonymous object, because this is a wire
 * format: something downstream parses it, and a shape that exists only inside
 * a method body changes without anyone noticing. `reason` is null rather than
 * absent so a consumer never has to tell "no reason given" from "this build
 * did not have the field".
 */
/**
 * What took a finding out of a review.
 *
 * The three refute grounds, plus two things that remove a finding without
 * arguing with it. `confidence` is the reviewer's own confidence, measured
 * against a floor the user set. `answered` is a human having ruled that this
 * finding is not to be reported here. They share one type because the
 * accounting is the same whoever did it: a finding is gone, and the report has
 * to say by whose hand.
 *
 * `answered` and `corrected` both come from a human ruling, but they are not
 * the same event. `corrected` is a refute pass killing a finding and citing a
 * ruling as what it stands on. `answered` is the ruling taking the finding out
 * by itself, with no pass involved and nothing to check.
 *
 * `rereview` is a new finding a re-review held back: below the re-review
 * floor, or low or nit. It is not `confidence`, because a finding at 0.9 can be
 * held back for its severity, and the footer counts the two apart.
 */
export type SuppressionGround = Ground | 'confidence' | 'answered' | 'rereview';

export interface SuppressionJson {
  finding: ReturnType<Finding['toJSON']>;
  ground: SuppressionGround;
  reason: string | null;
}

/**
 * A finding the refute pass killed, and what killed it.
 *
 * Kept rather than deleted, because a finding that vanishes between the review
 * and the report is indistinguishable from one that was never written. The
 * person reading the review has no way to tell a refuter doing its job from a
 * refuter quietly eating the thing they needed to see, and the second failure
 * looks exactly like a cleaner review.
 */
export class Suppression {
  constructor(
    readonly finding: Finding,
    /** A refute ground, or `confidence` when a floor withheld it. */
    readonly ground: SuppressionGround,
    /** One line a human can check the ground against, when the pass gave one. */
    readonly reason: string | undefined,
  ) {}

  toJSON(): SuppressionJson {
    return {
      finding: this.finding.toJSON(),
      ground: this.ground,
      reason: this.reason ?? null,
    };
  }
}

/** The findings from one review, and the operations that only make sense over all of them. */
export class FindingSet implements Iterable<Finding> {
  constructor(
    private readonly findings: readonly Finding[] = [],
    /**
     * What a refute pass took out, travelling with what it left.
     *
     * On the set rather than beside it so that every operation below has to
     * decide what happens to it. A set that dropped its suppressions on the
     * way through `deduped()` would report an honest count of survivors and
     * silently lose the account of what is missing.
     */
    private readonly _suppressed: readonly Suppression[] = [],
  ) {}

  /** What was killed, and why. Empty unless a refute pass ran. */
  get suppressed(): readonly Suppression[] {
    return this._suppressed;
  }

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
    return new FindingSet([...best.values()], this._suppressed);
  }

  /**
   * Withholds anything the reviewer is not sure enough about to be worth saying.
   *
   * The withheld findings are kept, not deleted, and for the same reason a
   * refuted one is: a finding that vanishes between the model and the report
   * is indistinguishable from one that was never written. That matters more
   * here than it does for a kill, because this floor is a number the user
   * guessed at — and the only way to tell whether they guessed well is to see
   * what fell below it.
   *
   * A floor of 0 withholds nothing and is the default. The threshold is not
   * ours to pick: it wants real findings to be set against.
   */
  atLeastConfident(floor: number): FindingSet {
    if (floor <= 0) return this;

    const kept: Finding[] = [];
    const withheld: Suppression[] = [];
    for (const finding of this.findings) {
      if (finding.confidence >= floor) kept.push(finding);
      else {
        withheld.push(
          new Suppression(
            finding,
            'confidence',
            `the reviewer rated it ${finding.confidence.toFixed(2)}, below the ${floor.toFixed(2)} floor`,
          ),
        );
      }
    }
    return new FindingSet(kept, [...this._suppressed, ...withheld]);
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
