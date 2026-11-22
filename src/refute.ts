// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentConfig, Effort } from './config.js';
import { describeProfile, type ReviewContext } from './context.js';
import {
  FindingSet,
  refuteOutputSchema,
  strictJsonSchema,
  type Finding,
  type RefuteOutput,
  Suppression,
  type Ground,
  type Ruling,
} from './findings.js';
import { CorrectionSet } from './corrections/index.js';
import { harnessOptions } from './harness.js';
import { Ceilings, type StoppedReason } from './ceilings.js';
import { Spend, type MessageSpend, type ReviewUsage } from './usage.js';
import type { ReviewEvent } from './events.js';

/**
 * What the refute pass is told, and what it is shown.
 *
 * Its own prompt, and that is the point of it. The reviewer's instructions
 * with the sign flipped would still be the party that wrote the findings,
 * asked to disagree with itself — and a model agreeing with itself is the
 * exact failure this pass exists to catch. So the refuter gets the findings
 * and none of the reasoning that produced them, the same read-only tools, and
 * one question: does this hold.
 *
 * Split the way the reviewer's prompt is split, for the same reason:
 * `instructions` says how to rule and never changes between runs, `render`
 * says what is being ruled on. The two are tuned independently.
 */
export class RefuteBrief {
  constructor(
    private readonly _findings: FindingSet,
    private readonly _context: ReviewContext,
    /**
     * The human rulings in force, printed under the findings they are about.
     *
     * Only what `grounds` returns is shown. The brief tells the pass that
     * `corrected` applies where a ruling is printed and nowhere else. Printing
     * a `wont-fix` here would hand it the one argument the taxonomy exists to
     * refuse it.
     */
    private readonly _corrections: CorrectionSet = CorrectionSet.empty(),
  ) {}

  /**
   * The standing instructions: how to rule, and what may justify a kill.
   *
   * Most of this is spent narrowing the grounds, because the grounds are the
   * only thing standing between a useful second pass and a slow way to lose
   * findings. A refuter with an open-ended licence to disagree will use it,
   * and every finding it takes with it leaves no mark on the review — the run
   * reads cleaner, not broken.
   */
  instructions(): string {
    return [
      'You are checking a code review that has already been written.',
      '',
      'Someone else read this change and produced the findings below. Your job is to rule on each',
      'one: does the code actually say what the finding says it says, and does the claim hold.',
      '',
      'You are not reviewing the change. A defect the review missed is not your problem, and there',
      'is nowhere in your answer to put it. You cannot reword a finding, move its severity, or',
      'split it in two. You rule on what you were given, and nothing else.',
      '',
      'Default to keep. A finding you kill leaves the review without a trace for the person reading',
      'it, so a kill has to be justified and a keep does not. When you are unsure, keep it: a review',
      'with one finding too many is a smaller failure than a review missing the one that mattered.',
      '',
      'Read before you rule. The snippet quoted in a finding was chosen by the party you are',
      'checking, and a claim can survive its own quotation. Open the file with Read and look at what',
      'surrounds the line; follow the callers when the claim is about them. A snippet that no longer',
      'matches the file is a reason to look, not a ground on its own — line numbers drift.',
      '',
      'There are exactly three grounds for killing a finding:',
      '- code: you opened the file and it does not say what the finding says. The claim rests on a',
      '  misreading — the guard it calls missing is two lines above, the value it calls unchecked is',
      '  checked by every caller.',
      '- convention: the code is deliberate and this repository does it this way throughout. The',
      '  finding is a disagreement about house style wearing a defect\'s clothes.',
      '- corrected: a human has already ruled on this same finding, as incorrect or as intentional.',
      '  Where there is such a ruling it is printed under the finding; where there is none, this',
      '  ground does not apply.',
      '',
      'Nothing else is a ground. In particular:',
      '- "I am not convinced" is not a ground. Doubt is what keep is for.',
      '- "This is minor" is not a ground. Severity is the reviewer\'s call and you cannot change it.',
      '- "They know and chose not to fix it" is not a ground. That is a real defect someone',
      '  deprioritised, and dropping it here would teach this tool to stop mentioning known bugs.',
      '',
      'Confidence is the reviewer\'s own estimate that the finding is real, and it sets how much you',
      'need before killing it:',
      '- 0.8 and above: the reviewer checked its work. Kill it only if you opened the file and it',
      '  plainly contradicts the finding — not because you read the same code differently.',
      '- 0.5 to 0.8: a convention that covers it, or code elsewhere that contradicts it, is enough.',
      '- below 0.5: the reviewer was already unsure. A ground that holds at all is enough.',
      '',
      'Answer with one ruling per finding, keyed by the fingerprint printed above it — copy that',
      'string exactly, it is the only way your answer is matched to a finding. A kill carries its',
      'ground and one line a human can check the ground against: name the file and line that',
      'contradicts the finding, not your conclusion about it. A keep carries null for both.',
      '',
      `Repository root: ${this._context.repo.root}`,
      'Paths you pass to tools are relative to that root, and the files on disk are the branch as it',
      'was reviewed.',
    ].join('\n');
  }

  /**
   * The findings as the refuter receives them.
   *
   * No diff, deliberately. The refuter is not being asked what the change did,
   * it is being asked whether a claim about the code holds, and it has the
   * tools to go and read that code. Handing it the diff as well would double
   * the cost of the call to re-supply the one view of the file the reviewer
   * has already drawn its conclusion from.
   *
   * No suggestion either, for a sharper reason: the suggested patch is the
   * reviewer's reasoning in its most persuasive form, and the pass exists to
   * be unpersuaded. Evidence is what a claim rests on; a suggestion is what
   * follows from believing it.
   */
  render(): string {
    const out: string[] = ['# Repository', ...describeProfile(this._context.profile), ''];

    out.push('# The review you are checking');
    out.push(this._change());
    // Said because the findings below are not the whole review. Without it a
    // refuter reading a regression claim has no way to know the claim is about
    // a short run of commits, not the branch.
    const since = this._context.since;
    if (since) {
      out.push(
        `It was a follow-up to an earlier review at ${since.sha.slice(0, 8)}, and looked only at what changed since. ` +
          'Only the findings it reported for the first time are here.',
      );
    }
    out.push(
      this._findings.isEmpty
        ? 'It reported nothing.'
        : `It reported ${this._findings.size} finding${this._findings.size === 1 ? '' : 's'}, most serious first.`,
    );

    for (const finding of this._findings.ranked()) out.push('', ...this._describe(finding));
    return out.join('\n');
  }

  /** Which tree the line numbers below refer to. */
  private _change(): string {
    const { repo } = this._context;
    if (repo.uncommitted) return `The working tree as it stands, against ${repo.base}.`;
    return `${repo.base} (${repo.baseSha.slice(0, 8)}) → ${repo.headSha?.slice(0, 8) ?? 'head'}.`;
  }

  /**
   * One finding, with the fingerprint as its heading.
   *
   * At the top and on a line of its own because it is the one part of this the
   * model has to reproduce character for character. Buried in a sentence it
   * gets paraphrased, and a ruling nobody can match to a finding is a ruling
   * that silently does nothing.
   */
  private _describe(finding: Finding): string[] {
    const out = [
      `## ${finding.id}`,
      `${finding.severity} · ${finding.category} · confidence ${finding.confidence.toFixed(2)}`,
      `${finding.path}:${finding.line}`,
      '',
      finding.title,
      finding.body,
    ];

    if (finding.evidence.length) {
      out.push('', 'Evidence the reviewer cited:');
      for (const cited of finding.evidence) out.push(`  ${cited.path}:${cited.line}  ${cited.snippet}`);
    }

    // Quoted, not summarised. This is the one part of the brief a person
    // wrote, and the only thing a `corrected` kill may rest on. A paraphrase
    // would have the pass arguing with a sentence nobody said.
    const ruled = this._corrections.grounds(finding.id);
    if (ruled) {
      out.push('', 'A human has already ruled on this finding:', `  ${ruled.oneLine()}`);
      if (ruled.citations.length) out.push(`  they pointed at: ${ruled.citations.join(' ')}`);
    }
    return out;
  }
}

export interface RefuteRunOptions {
  signal?: AbortSignal;
  /** Overrides the configured model for this call. */
  model?: string;
  /** Overrides the configured effort for this call. */
  effort?: Effort;
  /**
   * What this call may spend.
   *
   * Defaults to the whole configured ceiling, which means a refuted review can
   * cost up to twice what `--max-cost` names. That is the honest reading of
   * the flag today — it bounds a call, and there are now two. The caller is
   * the only party that knows what the review already spent, so passing the
   * remainder is its job, and wiring that up is what the accounting task is
   * for.
   */
  maxCost?: number;
  /**
   * The human rulings in force on this branch.
   *
   * Read by the caller, like everything else this class is handed. It makes
   * one model call and does no I/O of its own. Absent means a branch nobody
   * has answered, and then no kill on the `corrected` ground can hold.
   */
  corrections?: CorrectionSet;
  onEvent?: (event: ReviewEvent) => void;
}

/**
 * That a refute pass ran, and how it went.
 *
 * Carried on the review rather than returned beside it, because the thing a
 * reader needs is not "here are two results" — it is one review, minus what a
 * second opinion took out of it, with the taking accounted for. Absent means
 * no pass ran, which is not the same as a pass that dropped nothing.
 */
export interface RefutePass {
  /** Findings it took out. The detail of each is on `findings.suppressed`. */
  dropped: number;
  /**
   * Findings it left standing, of those it was given. A pass that did not run
   * left all of them.
   */
  kept: number;
  /**
   * Findings a continuation carried from the last review, which the pass was
   * not shown. Counted in neither `dropped` nor `kept`, so "kept all 2" cannot
   * describe a pass that made no call.
   */
  carried?: number;
  /** Why it did not finish, when it did not — and then `dropped` is zero. */
  stopped?: StoppedReason;
  /** What the second call spent, already counted in the review's totals. */
  usage: ReviewUsage;
  durationMs: number;
}

export interface RefuteResult {
  /** What the pass ruled, joined to the findings it was given. */
  rulings: RulingSet;
  /**
   * Present only when the pass did not run to the end.
   *
   * When it is set, `rulings` is empty and every finding survives. The two
   * always move together: there is no state where this pass both failed and
   * dropped something.
   */
  stopped?: StoppedReason;
  /**
   * What this call spent, on its own.
   *
   * Reported separately rather than folded into the review's, because the
   * caller is the only party that can decide what the two together mean —
   * see `Spend.merge`. A pass that never ran spent nothing, and says so
   * rather than being absent.
   */
  usage: ReviewUsage;
  durationMs: number;
  model: string;
}

/**
 * The rulings a pass produced, joined to the findings they are about.
 *
 * A class rather than an array because the join is the part that can go wrong
 * silently, and it is worth having one place that does it. The refuter answers
 * by fingerprint; nothing stops it answering about a fingerprint it invented,
 * or about the same one twice, and either mistake looks from the outside like
 * a pass that simply ruled on less than it was asked to.
 */
export class RulingSet implements Iterable<Ruling> {
  private constructor(
    private readonly _byFingerprint: Map<string, Ruling>,
    /**
     * Rulings naming a fingerprint no finding carries.
     *
     * Counted rather than discarded quietly. A model paraphrasing the key
     * instead of copying it produces a pass that appears to work and rules on
     * nothing, and this number is the only thing that tells the two apart.
     */
    readonly unmatched: number,
  ) {}

  /**
   * Joins rulings to findings on the fingerprint, and throws away the rest.
   *
   * A ruling naming a finding that does not exist is dropped rather than
   * raised: it changes nothing by definition, and failing the whole pass over
   * it would discard every ruling that did match.
   *
   * A finding ruled on twice keeps the first ruling — unless one of them is a
   * keep, in which case the keep wins. A model that contradicted itself about
   * a finding has said it is not sure, and unsure is what keep is for.
   */
  static match(output: RefuteOutput | undefined, findings: FindingSet): RulingSet {
    const known = new Set([...findings].map((f) => f.id));
    const byFingerprint = new Map<string, Ruling>();
    let unmatched = 0;

    for (const ruling of output?.rulings ?? []) {
      if (!known.has(ruling.fingerprint)) {
        unmatched++;
        continue;
      }
      const existing = byFingerprint.get(ruling.fingerprint);
      if (existing && (existing.decision === 'keep' || ruling.decision !== 'keep')) continue;
      byFingerprint.set(ruling.fingerprint, ruling);
    }

    return new RulingSet(byFingerprint, unmatched);
  }

  /** A pass that ruled on nothing — and the answer when there was nothing to rule on. */
  static none(): RulingSet {
    return new RulingSet(new Map(), 0);
  }

  get size(): number {
    return this._byFingerprint.size;
  }

  [Symbol.iterator](): Iterator<Ruling> {
    return this._byFingerprint.values();
  }

  /**
   * What was ruled about one finding, or nothing.
   *
   * Nothing is the common answer, and it means keep: a finding the pass never
   * mentioned is a finding nobody argued against.
   */
  for(finding: Finding): Ruling | undefined {
    return this._byFingerprint.get(finding.id);
  }

  /**
   * The findings that survive these rulings, carrying the ones that did not.
   *
   * Four things read as a keep, and only one of them is the refuter saying
   * keep. A finding it never mentioned stands, because nobody argued against
   * it. A kill that named no ground stands too: the instructions say a kill
   * carries what kills it, so a kill without one is the model failing to
   * justify itself, and the answer to that is the finding, not its absence.
   * And a kill on a ground that cannot hold stands — see `_holds`.
   *
   * Suppressions already on the set are carried forward rather than replaced.
   * Nothing applies two passes today; a method that quietly discarded the
   * first one's account if anything ever did is not worth the line it saves.
   *
   * The rulings are passed in because one of the three grounds is a claim
   * about them. Passing none is the honest default, not a convenience for
   * callers: a pass whose grounds cannot be checked keeps every finding it
   * tried to kill on one.
   */
  applyTo(findings: FindingSet, corrections: CorrectionSet = CorrectionSet.empty()): FindingSet {
    const kept: Finding[] = [];
    const suppressed: Suppression[] = [];

    for (const finding of findings) {
      const ruling = this.for(finding);
      if (ruling?.decision !== 'drop' || !ruling.ground || !RulingSet._holds(ruling.ground, finding, corrections)) {
        kept.push(finding);
        continue;
      }
      suppressed.push(new Suppression(finding, ruling.ground, ruling.reason ?? undefined));
    }

    return new FindingSet(kept, [...findings.suppressed, ...suppressed]);
  }

  /**
   * Whether a ground is one this pass can actually be standing on.
   *
   * Two of the three are claims about the code. A kill on `code` or
   * `convention` stands or falls on evidence anybody can go and read, so the
   * pass may assert it. `corrected` is a claim about a human: that someone
   * already ruled on this exact finding. The model cannot be the only witness
   * to that, so it is looked up here.
   *
   * The lookup is deliberately narrow. It goes by fingerprint, not by file or
   * wording, so the finding ruled on last month is the finding in front of the
   * pass now. And it goes through `grounds`, so only the two labels the
   * taxonomy licenses can answer. A `wont-fix` sitting in the ledger, printed
   * nowhere in the brief, cannot become a reason to drop the defect it
   * concedes.
   *
   * A missing ruling leaves the finding standing. A kill has to point at
   * something outside the finding that contradicts it, and a ground nobody can
   * check points at nothing. Leaving that to the model's good behaviour would
   * leave the one rule that makes this pass safe to the party it checks.
   */
  private static _holds(ground: Ground, finding: Finding, corrections: CorrectionSet): boolean {
    if (ground !== 'corrected') return true;
    return corrections.grounds(finding.id) !== undefined;
  }
}

/**
 * What came back from a refute call, and whether the call finished at all.
 *
 * Its own class because this is the decision the pass most needs to get right
 * and cannot be seen getting wrong. Every failure here — the call threw, it
 * hit a ceiling, it answered with something that is not a set of rulings —
 * produces the same visible result as a pass that read everything and decided
 * to keep it all: nothing is dropped. One of those is the tool working and
 * the other is the tool broken, and without this distinction the report says
 * the same thing about both.
 */
export class RefuteOutcome {
  private constructor(
    /** The rulings, when there are any to have. */
    readonly output: RefuteOutput | undefined,
    /** Why the pass did not finish, when it did not. */
    readonly stopped: StoppedReason | undefined,
  ) {}

  /** A call that ended in a throw: a ceiling, or a fault. */
  static threw(ceilings: Ceilings, err: unknown): RefuteOutcome {
    return new RefuteOutcome(
      undefined,
      ceilings.fromError(err) ?? {
        reason: 'error',
        // Phrased to follow "it did not finish because…", the way every
        // `StoppedReason` in the tool reads. The label beside it already says
        // which pass this is about.
        detail: `it failed — ${err instanceof Error ? err.message : String(err)}.`,
      },
    );
  }

  /** A call that ran to a result, whatever that result turned out to be. */
  static of(ceilings: Ceilings, result: RefuteResultMessage | undefined): RefuteOutcome {
    if (!result) {
      return new RefuteOutcome(undefined, {
        reason: 'error',
        detail: 'it ended without a result.',
      });
    }
    if (result.subtype !== 'success') return new RefuteOutcome(undefined, ceilings.fromResult(result));

    // Covers a missing `structured_output` as well as a malformed one: both
    // are the channel failing to produce rulings, and the answer to either is
    // to keep every finding.
    const parsed = refuteOutputSchema.safeParse(result.structured_output);
    if (!parsed.success) {
      return new RefuteOutcome(undefined, {
        reason: 'error',
        detail: 'it returned nothing matching the ruling schema.',
      });
    }
    // An empty list of rulings is a finished pass that argued with nothing,
    // not a failure. It reads identically to every failure above, which is
    // the entire reason this class exists.
    return new RefuteOutcome(parsed.data, undefined);
  }

  get completed(): boolean {
    return this.stopped === undefined;
  }
}

/** As much of the SDK's result message as this pass has an opinion about. */
interface RefuteResultMessage {
  subtype: string;
  errors?: readonly string[];
  structured_output?: unknown;
}

/**
 * Runs the refute pass: one call over the findings a review produced.
 *
 * One call over all of them rather than one per finding, and not only because
 * it is cheaper. A refuter holding the whole list can see that three findings
 * rest on the same misreading of one function, which is a thing no run that
 * sees them one at a time can notice.
 *
 * It gets the same harness the review got: the same root, the same withheld
 * tools, the same confinement. What it does not get is the coverage floor.
 * That floor exists because a review claims an absence — "nothing else here is
 * wrong" — which is worth something only if the files were opened. A refuter
 * claims nothing about files it did not open: it reads what the findings point
 * at, and a finding it never investigated it keeps.
 *
 * Nothing thrown by the call escapes this class except a cancellation, which
 * is where it parts company with the reviewer. A review that fails has
 * produced nothing, so raising is the honest answer. A refute pass that fails
 * has a finished review sitting behind it, and discarding that because the
 * optional second opinion broke would be the tool throwing away work it had
 * already done. An abort is different in kind: it is not the pass failing, it
 * is the caller saying stop.
 */
export class Refuter {
  constructor(private readonly _config: AgentConfig) {}

  /**
   * What is left of a review's ceiling once the review itself is paid for.
   *
   * `--max-cost` names what a review may cost, and a review is two calls when
   * this pass runs. Handing the second call the whole ceiling again would
   * quietly let a flag that says one dollar spend two.
   *
   * An unpriced review subtracts nothing. That is not an oversight: a run on
   * a subscription reports no cost because nothing was metered, and treating
   * "unknown" as "all of it" would leave no budget for a call that is not
   * being billed in the first place.
   */
  static remainingBudget(maxCost: number, spent: number | undefined): number {
    return Math.max(0, maxCost - (spent ?? 0));
  }

  async refute(
    findings: FindingSet,
    context: ReviewContext,
    options: RefuteRunOptions = {},
  ): Promise<RefuteResult> {
    const startedAt = Date.now();
    const model = options.model ?? this._config.model;

    // Nothing to rule on is not a model call. An empty review is the common
    // case on a sound change, and paying a second call to confirm that a list
    // of nothing contains nothing is the easiest waste here to avoid.
    if (findings.isEmpty) return { rulings: RulingSet.none(), usage: Spend.none(), durationMs: 0, model };

    // Built from the configured ceiling, not from what this call may spend.
    // The two differ when the caller passes the remainder of a shared budget,
    // and the message this produces is read by a person who set `--max-cost`
    // once: naming the leftover as "the ceiling" would report a number they
    // never chose. The remainder still binds the call — it goes to
    // `harnessOptions` below — it just does not name itself in the answer.
    const ceilings = new Ceilings(this._config.maxSteps, this._config.maxCost);
    /**
     * Usage as it accrues, keyed by message id.
     *
     * The same shape the reviewer keeps, and for the same reason: a call that
     * hits its budget throws instead of producing a result, and the result is
     * where the totals live. Without this a refute pass that spent real money
     * and then died would report having spent nothing — which is the one
     * reading of a ceiling nobody could act on.
     */
    const spent = new Map<string, MessageSpend>();
    let result: Extract<SDKMessage, { type: 'result' }> | undefined;

    const outcome = await this._call(findings, context, options, model, spent).then(
      (message) => {
        result = message;
        return RefuteOutcome.of(ceilings, message);
      },
      (err) => {
        // A cancellation is the caller saying stop, and it is the one throw
        // this class must not absorb. Everything else here is a second
        // opinion that failed to arrive, which is worth reporting under a
        // finished review; a Ctrl-C is not, and swallowing it would print a
        // full report underneath someone's attempt to stop the run.
        if (options.signal?.aborted) throw err;
        return RefuteOutcome.threw(ceilings, err);
      },
    );

    return {
      // Empty whenever the pass did not finish, and `applyTo` keeps every
      // finding it has no ruling for — so a failed pass takes nothing with it.
      rulings: RulingSet.match(outcome.output, findings),
      ...(outcome.stopped && { stopped: outcome.stopped }),
      usage: result ? Spend.fromResult(result) : Spend.fromMessages(spent),
      durationMs: Date.now() - startedAt,
      model,
    };
  }

  /** The call itself. Throws what the SDK throws; the caller reads it. */
  private async _call(
    findings: FindingSet,
    context: ReviewContext,
    options: RefuteRunOptions,
    model: string,
    spent: Map<string, MessageSpend>,
  ): Promise<Extract<SDKMessage, { type: 'result' }> | undefined> {
    const brief = new RefuteBrief(findings, context, options.corrections);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort);
    if (options.signal?.aborted) controller.abort();

    const run = query({
      prompt: brief.render(),
      options: {
        ...harnessOptions({
          root: context.repo.root,
          instructions: brief.instructions(),
          model,
          effort: options.effort ?? this._config.effort,
          maxSteps: this._config.maxSteps,
          maxCost: options.maxCost ?? this._config.maxCost,
          hooks: {
            ...(options.onEvent && {
              onCall: (name, detail) => options.onEvent!({ type: 'tool_call', name, ...(detail && { detail }) }),
            }),
          },
        }),
        outputFormat: { type: 'json_schema', schema: strictJsonSchema(refuteOutputSchema) },
        abortController: controller,
      },
    });

    let result: Extract<SDKMessage, { type: 'result' }> | undefined;
    try {
      for await (const message of run) {
        if (message.type === 'result') result = message;
        // Keyed rather than summed: a streamed assistant message is re-sent as
        // it grows, and adding each arrival would count it twice.
        else if (message.type === 'assistant' && message.message.usage) {
          const usage = message.message.usage;
          spent.set(message.message.id, {
            input: usage.input_tokens ?? 0,
            output: usage.output_tokens ?? 0,
            cacheRead: usage.cache_read_input_tokens ?? 0,
            cacheWrite: usage.cache_creation_input_tokens ?? 0,
          });
        }
      }
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }
    return result;
  }
}
