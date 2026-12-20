// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { query, type SDKMessage, type StopHookInput } from '@anthropic-ai/claude-agent-sdk';
import type { AgentConfig, Effort } from './config.js';
import { looksGenerated, renderContext, type ContextFile, type ReviewContext } from './context.js';
import { refreshCatalogue } from './models.js';
import {
  FindingSet,
  Verdict,
  WorkspaceFiles,
  reviewOutputSchema,
  strictJsonSchema,
  type ReviewOutput,
} from './findings.js';
import { harnessOptions } from './harness.js';
import { Ceilings, type StoppedReason } from './ceilings.js';
import { Spend, type MessageSpend, type ReviewUsage } from './usage.js';
import type { ReviewEvent } from './events.js';
import {
  Continuation,
  NewFindingBar,
  OutcomeSet,
  continuationOutputSchema,
  type ContinuationOutput,
  type Reconciliation,
} from './reconcile/index.js';
import { CorrectionSet } from './corrections/index.js';
import type { Recalled } from './knowledge/index.js';
import type { RefutePass } from './refute.js';

/**
 * Which changed files the reviewer actually opened.
 *
 * One loop reading what it chooses is cheaper and reasons across files, but it
 * gives up the guarantee that every changed file was looked at. This is the
 * accounting taken in exchange: a number printed beside the review, rather than
 * a promise nobody can check. A run that read four of forty files and said
 * nothing is not a clean review, and without this it would read like one.
 */
export class CoverageLedger {
  private readonly _changed: Set<string>;
  private readonly _opened = new Set<string>();

  /**
   * `sinceLastReview` says the changed files are those since the last review,
   * not the whole branch. Said in the line rather than left implied: "3 of 3"
   * on a fifty-file branch reads as a thorough review of all of it.
   */
  constructor(
    changed: readonly string[],
    private readonly _sinceLastReview = false,
  ) {
    this._changed = new Set(changed);
  }

  /** Records a path the reviewer asked for. Paths it invented are ignored. */
  record(path: string | undefined): void {
    if (!path) return;
    const normalised = path.replace(/^\.\//, '');
    if (this._changed.has(normalised)) this._opened.add(normalised);
  }

  get opened(): string[] {
    return [...this._opened].sort();
  }

  get unopened(): string[] {
    return [...this._changed].filter((p) => !this._opened.has(p)).sort();
  }

  get changedCount(): number {
    return this._changed.size;
  }

  /** Whether the changed files are those since the last review, not the whole branch. */
  get sinceLastReview(): boolean {
    return this._sinceLastReview;
  }

  /** Nothing changed is full coverage, not a division by zero. */
  get ratio(): number {
    return this._changed.size === 0 ? 1 : this._opened.size / this._changed.size;
  }

  describe(): string {
    if (this._changed.size === 0) return 'no changed files';
    const unopened = this.unopened;
    const files = this._sinceLastReview ? 'files changed since the last review' : 'changed files';
    const head = `read ${this._opened.size} of ${this._changed.size} ${files}`;
    return unopened.length === 0 ? head : `${head} · unread: ${unopened.join(', ')}`;
  }
}

/**
 * What the reviewer is held to, as opposed to what it was shown.
 *
 * A deleted file has nothing to open, a binary has nothing to read, and a
 * lockfile is not what anyone means by "did you look at the change". Holding a
 * run to those would send it back to fetch files that cannot inform it, and
 * the nudge would name paths it is bound to fail on.
 *
 * Reported coverage still counts every changed file — that number is meant to
 * be honest about the diff, not flattering about the run.
 */
export function readableFiles(files: readonly ContextFile[]): string[] {
  return files.filter((f) => f.status !== 'deleted' && !f.binary && !looksGenerated(f.path)).map((f) => f.path);
}

/**
 * Sends a review back when it reports on code it never opened.
 *
 * `hasToolCall('report_review')` used to make reporting the end of a review,
 * and nothing in the Agent SDK replaces it: the model fills in the schema
 * whenever it feels ready, and measured runs did so after four reads of a
 * fifty-five file diff. A ceiling stops a run that reads too much; this is the
 * floor that catches one that reads too little.
 *
 * It nudges rather than enforces. The floor is not reached by insisting — a
 * run that has been sent back twice and is still short gets to report anyway,
 * with its coverage stated beside the findings. The alternative is a review
 * that never returns, which is worse than a shallow one that admits it.
 */
export class CoverageGate {
  private _nudges = 0;

  constructor(
    private readonly _ledger: CoverageLedger,
    /** The files a run can fairly be held to. */
    private readonly _expected: readonly string[],
    private readonly _floor: number,
    /**
     * Two, and fixed. Each nudge costs a round of reading, and a model that
     * ignored the first two is not going to yield to a third — it is going to
     * spend the budget that should have paid for the review.
     */
    private readonly _maxNudges = 2,
    private readonly _onEvent?: (event: ReviewEvent) => void,
  ) {}

  /** How many times the run was sent back. Reported beside the coverage. */
  get nudges(): number {
    return this._nudges;
  }

  /**
   * The files still unopened, or undefined when the run may finish.
   *
   * Nothing to be held to, no floor asked for, or already sent back as often
   * as it is worth. `stop_hook_active` is deliberately not the guard: it says
   * only that some stop hook is mid-retry, which cannot express "twice".
   */
  private _shortfall(): { read: number; unread: string[] } | undefined {
    if (this._floor <= 0 || this._expected.length === 0 || this._nudges >= this._maxNudges) return undefined;

    const opened = new Set(this._ledger.opened);
    const unread = this._expected.filter((path) => !opened.has(path));
    const read = this._expected.length - unread.length;
    if (read / this._expected.length >= this._floor) return undefined;

    return { read, unread };
  }

  private _nudge(short: { read: number; unread: string[] }): string {
    this._nudges++;
    this._onEvent?.({ type: 'coverage_nudge', read: short.read, expected: this._expected.length });
    return this._reason(short.read, short.unread);
  }

  /**
   * Bound for `options.hooks.PreToolUse`, matched to the report tool.
   *
   * This is the half that works, and the reason both halves exist. With
   * `outputFormat` set, submitting the review is an *end-turn* tool call: the
   * turn is over the moment it succeeds. Measured — a Stop hook fires and
   * blocks, and the run ends one second later anyway, because by then the
   * output has committed and there is no turn left to send back. Refusing the
   * call is early enough; blocking the stop is not.
   */
  report = async (input: unknown) => {
    const pre = input as { hook_event_name?: string };
    if (pre.hook_event_name !== 'PreToolUse') return {};

    const short = this._shortfall();
    if (!short) return {};

    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse' as const,
        permissionDecision: 'deny' as const,
        permissionDecisionReason: this._nudge(short),
      },
    };
  };

  /**
   * Bound for `options.hooks.Stop`.
   *
   * Kept for the exit the tool hook cannot see: a run that stops without
   * submitting a review at all, having written its findings as prose. That
   * turn has not ended on a tool, so blocking it still has somewhere to go.
   */
  stop = async (input: unknown) => {
    const stop = input as StopHookInput;
    if (stop.hook_event_name !== 'Stop') return {};

    const short = this._shortfall();
    if (!short) return {};

    return { decision: 'block' as const, reason: this._nudge(short) };
  };

  /**
   * Why it is going back, and what would satisfy it.
   *
   * The last two sentences are load-bearing. Told only that it has not read
   * enough, a model reads more and then justifies the trip with findings it
   * would not otherwise have written — which converts a coverage problem into
   * a false-positive problem, and the second is harder to notice.
   */
  private _reason(read: number, unread: readonly string[]): string {
    const shown = unread.slice(0, 12);
    const rest = unread.length - shown.length;
    // A second nudge that reads identically to the first is a message the
    // model has already declined to act on. Say that it is the second, and
    // that it is the last — the wording is the only lever left.
    const again =
      this._nudges > 1
        ? [
            'You were asked this once already and reported again without reading. This is the',
            'last time you will be sent back; the next report is accepted whatever it rests on.',
            '',
          ]
        : [];
    return [
      `You have opened ${read} of ${this._expected.length} changed files. A review that reports`,
      'on code it has not read is a guess wearing the clothes of a judgement.',
      '',
      ...again,
      '',
      'Open these with Read before reporting — a grep over a directory does not count,',
      'because matching lines are not the code around them:',
      ...shown.map((path) => `  ${path}`),
      ...(rest > 0 ? [`  …and ${rest} more`] : []),
      '',
      'Then submit the review. If they turn out to be correct, say nothing about them —',
      'an empty review is a good review when the change is sound. Do not write findings',
      'to justify the extra reading.',
    ].join('\n');
  }
}

export type { ReviewUsage };

export type { StoppedReason };

export interface ReviewResult {
  /**
   * What became of the last review's findings, when this run continued one.
   *
   * Absent on a fresh review, which is not the same as a continuation that
   * found nothing to say: a reader who cannot tell those apart cannot tell
   * whether this branch has been looked at before.
   */
  reconciled?: Reconciliation;
  /**
   * What the review is reporting — and, on `findings.suppressed`, what a
   * refute pass took out of it.
   *
   * The two travel together rather than as separate fields because they are
   * one account of one review: every finding is in exactly one of them, and a
   * caller holding the survivors alone cannot tell a review that found three
   * problems from one that found five and lost two.
   */
  findings: FindingSet;
  summary: string;
  verdict: Verdict;
  coverage: CoverageLedger;
  /** How many times the run was sent back for reading too little. */
  nudges: number;
  /**
   * What a refute pass did to these findings, when one ran.
   *
   * Absent when none ran, which is not the same as one that dropped nothing —
   * a reader who cannot tell those apart cannot tell whether the review in
   * front of them has been second-guessed.
   */
  refuted?: RefutePass;
  /** Present only when the review did not run to the end. */
  stopped?: StoppedReason;
  /**
   * Totals across every call the run made, not just the last one.
   * `getResponse()` reports only the final round, which on a tool loop omits
   * most of what was spent.
   */
  usage: ReviewUsage;
  durationMs: number;
  model: string;
  effort: Effort;
  /**
   * Where the review was read from: the schema-constrained channel, or prose
   * recovered after a run ended before it could report. The second is a
   * salvaged review and worth saying so beside the findings.
   */
  channel: 'structured' | 'recovered' | 'none';
}

export interface ReviewRunOptions {
  signal?: AbortSignal;
  /**
   * What Weigh knows about this repository that bears on this change.
   *
   * Found by the caller, because retrieval is a read against a store and this
   * class takes no I/O of its own beyond the model call. Absent is a review
   * that was told nothing, which is what an unprimed repository gets.
   */
  knowledge?: Recalled;
  /**
   * The review this one continues, when it continues one.
   *
   * Decided by the caller from the stored record, because it is a fact about
   * which reviews exist rather than anything the loop can see.
   */
  continuation?: Continuation;
  /**
   * What humans have already ruled about findings in this repository.
   *
   * Read by the caller, as `knowledge` is. Absent means a repository nobody
   * has answered yet, which is every repository until someone does.
   */
  corrections?: CorrectionSet;
  /** Overrides the configured model for this run. */
  model?: string;
  /** Overrides the configured effort for this run. */
  effort?: Effort;
  onEvent?: (event: ReviewEvent) => void;
}

export type { ReviewEvent };

/**
 * Reads a review out of whatever text is left when the structured channel
 * produced nothing.
 *
 * It used to be the main path, back when the schema was a request a provider
 * could decline. It is not any more — `outputFormat` returns the review as a
 * parsed object, and a measured run wrote zero characters outside it. What
 * keeps this here is the run that ends early: hit the turn ceiling or the
 * budget and there is no structured output, only the prose the model had
 * written by then. Recovering a review from that beats discarding one that was
 * actually carried out.
 */
export class ReviewOutputParser {
  parse(text: string): ReviewOutput {
    const data = this._extractJson(text);
    if (data === undefined) {
      throw new Error(
        `The model did not return a review. Expected JSON matching the review schema, got ${
          text.length ? `${text.length} characters starting "${text.slice(0, 80)}"` : 'nothing'
        }.`,
      );
    }
    const parsed = reviewOutputSchema.safeParse(data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(
        `The model's review did not match the schema: ${issue?.message}${
          issue?.path.length ? ` at ${issue.path.join('.')}` : ''
        }`,
      );
    }
    return parsed.data;
  }

  /** The whole string, a fenced block, or the widest brace-delimited span. */
  private _extractJson(text: string): unknown {
    const candidates = [text.trim()];

    // Found by index rather than by a pattern: on a long reply full of stray
    // fences, a regex with two repeats that can match the same whitespace
    // backtracks polynomially, and this text is whatever the model wrote.
    const open = text.indexOf('```');
    const close = open === -1 ? -1 : text.indexOf('```', open + 3);
    if (close !== -1) candidates.push(text.slice(open + 3, close).replace(/^json/, '').trim());

    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));

    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        return JSON.parse(candidate);
      } catch {
        continue;
      }
    }
    return undefined;
  }
}

/**
 * Runs one review.
 *
 * A single model call over the assembled context, with the read-only tools and
 * hard ceilings on steps and spend. The model decides what to open; the
 * pipeline decides what it is looking at, what it may touch, and when to stop.
 */
export class Reviewer {
  constructor(private readonly _config: AgentConfig) {}

  /**
   * The reviewer's standing instructions.
   *
   * Separate from the context so the two can be tuned independently: this says
   * how to review, the context says what is being reviewed. Both are prompt,
   * and this phase is where their wording actually decides quality.
   */
  private _instructions(context: ReviewContext, options: ReviewRunOptions = {}): string {
    return [
      'You are reviewing a specific set of changes in a repository you have read-only access to.',
      '',
      'Your job is to find defects a careful colleague would catch, and to say nothing otherwise.',
      'An empty review is a good review when the change is sound — reviewers who always find',
      'something train people to stop reading.',
      '',
      'Method:',
      '- The diff tells you what changed. It does not tell you whether it is correct.',
      '  Open the surrounding code: the definition being called, the callers of what changed,',
      '  the tests that cover it.',
      '- Judge the change against this repository as it is, not against a style you prefer.',
      '  The conventions above were read from the repository itself.',
      '- Every finding must cite the code it rests on, by path and line, quoted exactly.',
      '  A claim you cannot cite is a claim you have not checked.',
      '- Report what is wrong, not what is missing from your understanding. If you could not',
      '  read something you needed, say so in the summary rather than guessing.',
      '',
      'Severity means consequence, not effort:',
      '- critical: data loss, a security hole, or a break in production.',
      '- high: wrong behaviour a user or caller will hit.',
      '- medium: wrong behaviour under conditions that are plausible but not routine.',
      '- low: correct today, fragile tomorrow.',
      '- nit: readability and consistency. Use sparingly; these are the findings people resent.',
      '',
      'Confidence is your own estimate that the finding is real and that you have understood',
      'the code correctly. Below 0.5, you are guessing — investigate further or drop it.',
      '',
      'Finish with a recommendation on the change as a whole:',
      '- block: something here will break, lose data, or open a hole. Do not merge as it stands.',
      '- needs_work: wrong behaviour worth fixing before merge, none of it dangerous.',
      '- approve: nothing to fix, or only low and nit findings. Code that is correct today does',
      '  not hold a change back; report those findings and approve.',
      'Judge the change, not the count — a handful of low findings is an approve, and one critical',
      'is a block however small the diff. If several low findings together amount to wrong',
      'behaviour, say so by rating that finding medium, not by withholding the approval.',
      '',
      'Open the summary with the thing that matters most. Someone who reads one sentence and',
      'stops should still know what it is.',
      '',
      'When you have finished investigating, fill in the review schema: every finding, plus a',
      'short summary. That schema is the only way a review is returned — there is nothing to',
      'call and no prose version. No findings is an empty list, not silence.',
      '',
      `Repository root: ${context.repo.root}`,
      'Paths you pass to tools are relative to that root.',
      // Appended rather than interleaved: the standing instructions are what a
      // review is, and these are each one more thing to do within it. What is
      // remembered comes first because it changes how the whole change is
      // read; continuing a review is a task on top of that.
      ...(options.knowledge && !options.knowledge.isEmpty ? [options.knowledge.instructions()] : []),
      // Empty for a continuation with nothing to rule on that was shown the
      // whole branch: that is a fresh review, and adds nothing to say.
      ...[options.continuation?.instructions(context)].filter((text): text is string => Boolean(text)),
    ].join('\n');
  }

  /**
   * The message the review arrives in.
   *
   * What is remembered, then the change, then the findings being ruled on. All
   * three are material to read rather than instructions about how to read it,
   * which is why they are one message and not three — and the claims lead
   * because a judgement is formed in the order it is given.
   */
  private _prompt(context: ReviewContext, options: ReviewRunOptions): string {
    return [options.knowledge?.render(), renderContext(context), options.continuation?.render(context)]
      .filter(Boolean)
      .join('\n\n');
  }

  async review(context: ReviewContext, options: ReviewRunOptions = {}): Promise<ReviewResult> {
    const startedAt = Date.now();
    const model = options.model ?? this._config.model;
    const coverage = new CoverageLedger(
      context.files.map((f) => f.path),
      Boolean(context.since),
    );
    const gate = new CoverageGate(
      coverage,
      readableFiles(context.files),
      this._config.coverageFloor,
      2,
      options.onEvent,
    );

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort);
    if (options.signal?.aborted) controller.abort();

    let result: Extract<SDKMessage, { type: 'result' }> | undefined;
    let text = '';
    /**
     * Usage as it accrues, keyed by message id.
     *
     * The result message carries the authoritative totals, and a run that hits
     * a ceiling never produces one — the iterator throws instead. Keeping a
     * running tally is what lets a truncated review still report what it
     * spent. Keyed rather than summed because a streamed assistant message is
     * re-sent as it grows, and adding each arrival would count it twice.
     */
    const spent = new Map<string, MessageSpend>();
    let ceiling: StoppedReason | undefined;

    const continuation = options.continuation;
    const run = query({
      prompt: this._prompt(context, options),
      options: {
        ...harnessOptions({
          root: context.repo.root,
          instructions: this._instructions(context, options),
          model,
          effort: options.effort ?? this._config.effort,
          maxSteps: this._config.maxSteps,
          maxCost: this._config.maxCost,
          hooks: {
            recorder: coverage,
            ...(options.onEvent && {
              onCall: (name, detail) =>
                options.onEvent!({ type: 'tool_call', name, ...(detail && { detail }) }),
            }),
          },
          onStop: gate.stop,
          onReport: gate.report,
        }),
        // The review comes back as a parsed object rather than as prose to
        // be mined for one. The same schema the findings model defines, so
        // there is no second description of a finding to drift from it — and
        // when the run is a continuation, that schema with somewhere to put a
        // ruling on each finding it was handed.
        outputFormat: {
          type: 'json_schema',
          schema: strictJsonSchema(continuation?.rulesOn ? continuationOutputSchema : reviewOutputSchema),
        },
        abortController: controller,
      },
    });

    // Costs nothing: the answer is ready before the stream is consumed, and
    // this subprocess exists either way. It is what keeps `-m opus` pointing
    // at the current Opus rather than the one this code was written against.
    refreshCatalogue(run);

    try {
      for await (const message of run) {
        if (message.type === 'assistant') {
          for (const block of message.message.content) {
            if (block.type === 'text') text += block.text;
          }
          const usage = message.message.usage;
          if (usage) {
            spent.set(message.message.id, {
              input: usage.input_tokens ?? 0,
              output: usage.output_tokens ?? 0,
              cacheRead: usage.cache_read_input_tokens ?? 0,
              cacheWrite: usage.cache_creation_input_tokens ?? 0,
            });
          }
        } else if (message.type === 'result') {
          result = message;
        }
      }
    } catch (err) {
      // A ceiling is an outcome, not a failure: the run did the work, it just
      // ran out of room. Anything else — no credentials, a broken workspace —
      // is a failure, and dressing one up as an empty review would hide it.
      ceiling = this._ceilings.fromError(err);
      if (!ceiling) throw err;
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }

    if (!result && !ceiling) {
      throw new Error('The review ended without a result. This is a bug in the harness.');
    }

    // Everything below survives a run that stopped early, because everything
    // below was already paid for. A review cut off by its budget has still
    // read files, still spent tokens, and may still have written findings —
    // throwing all of that away to report "exceeded max cost" tells the user
    // the one thing they already know and none of the things they do not.
    const stopped = ceiling ?? (result!.subtype === 'success' ? undefined : this._describeStop(result!));
    const output = result ? this._readOutput(result, text, continuation) : this._recover(text);
    // Deduped, then floored. The floor runs before the verdict is formed, so a
    // finding too uncertain to report is also too uncertain to compel a
    // recommendation — a `high` the model rated 0.3 should not be the reason a
    // change is blocked while going unmentioned in the report.
    const floored = FindingSet.from(output?.findings ?? [], new WorkspaceFiles(context.repo.root))
      .deduped()
      .atLeastConfident(this._config.confidenceFloor);
    // A re-review holds new findings to a higher bar, before they are matched
    // to the prior ones, so what it holds back is not counted as new either.
    const reported = continuation?.isReReview
      ? new NewFindingBar(this._config.rereviewConfidenceFloor).applyTo(
          floored,
          new Set(continuation.findings.map((f) => f.id)),
        )
      : floored;

    // A continuation was told not to restate what it was handed, so what it
    // reported is not the whole review. Whatever it did not resolve goes back
    // in before anything downstream counts findings — the verdict below is
    // formed from this set, and a carried critical finding has to reach it.
    const outcomes = continuation
      ? OutcomeSet.match(this._rulings(output), continuation, reported, options.corrections)
      : undefined;
    const reconciled = outcomes ? outcomes.applyTo(reported) : reported;

    // Applied last, and before the verdict.
    //
    // Last, because the set of findings is not settled until what the
    // continuation carried is back in it. A `wont-fix` has to catch the
    // carried copy as well as a fresh report of the same thing.
    //
    // Before the verdict, because a defect someone deliberately deprioritised
    // must not be the reason this change is blocked. Blocking on it would be
    // the loudest possible way of reporting a finding the report itself is not
    // allowed to mention.
    const findings = (options.corrections ?? CorrectionSet.empty()).applyTo(reconciled);

    options.onEvent?.({ type: 'done', findings: findings.size });

    return {
      findings,
      summary: output?.summary ?? this._summarise(stopped, coverage),
      // A run that did not finish cannot claim nothing else is wrong, however
      // clean what it did read looked.
      verdict: stopped ? Verdict.stopped(findings) : Verdict.from(output?.verdict, findings),
      coverage,
      nudges: gate.nudges,
      ...(outcomes && { reconciled: outcomes.reconciliation(context.since?.sha) }),
      ...(stopped && { stopped }),
      usage: result ? Spend.fromResult(result) : Spend.fromMessages(spent),
      durationMs: Date.now() - startedAt,
      model,
      effort: options.effort ?? this._config.effort,
      channel: output === undefined ? 'none' : result ? this._channel(result) : 'recovered',
    };
  }

  private _channel(result: Extract<SDKMessage, { type: 'result' }>): 'structured' | 'recovered' {
    return result.subtype === 'success' && result.structured_output !== undefined ? 'structured' : 'recovered';
  }

  /**
   * The review, from whichever channel has one — or nothing.
   *
   * Returning undefined rather than throwing is the point: a truncated run
   * whose prose holds no parseable review is not an error to be raised, it is
   * a review with no findings and a reason. The reason is reported; the
   * coverage and the spend are reported with it.
   */
  private _readOutput(
    result: Extract<SDKMessage, { type: 'result' }>,
    text: string,
    continuation?: Continuation,
  ): ReviewOutput | undefined {
    const structured = result.subtype === 'success' ? result.structured_output : undefined;
    if (structured !== undefined) return this._parseStructured(structured, continuation);
    if (!text) return undefined;
    try {
      return new ReviewOutputParser().parse(text);
    } catch {
      return undefined;
    }
  }

  /** The ceilings this review was given, for reading back out of a run that hit one. */
  private get _ceilings(): Ceilings {
    return new Ceilings(this._config.maxSteps, this._config.maxCost);
  }

  /** Whatever prose survived a run that threw before reporting. */
  private _recover(text: string): ReviewOutput | undefined {
    if (!text) return undefined;
    try {
      return new ReviewOutputParser().parse(text);
    } catch {
      return undefined;
    }
  }

  /** Said in place of a summary the run never wrote. */
  private _summarise(stopped: StoppedReason | undefined, coverage: CoverageLedger): string {
    if (!stopped) return 'The model returned no summary.';
    // Counts only. The unread list is already on the coverage line below, and
    // repeating it here pushes the sentence that matters off the screen.
    return [
      `This review did not finish: ${stopped.detail}`,
      `It opened ${coverage.opened.length} of ${coverage.changedCount} changed files and reported nothing before it stopped.`,
      'Treat the absence of findings as unknown, not as approval.',
    ].join(' ');
  }

  private _describeStop(result: Extract<SDKMessage, { type: 'result' }>): StoppedReason {
    return this._ceilings.fromResult({
      subtype: result.subtype,
      ...('errors' in result && { errors: result.errors }),
    });
  }

  /**
   * The rulings a continuation returned, if it returned any.
   *
   * Absent whenever the answer came back as prose — a run recovered after a
   * ceiling has findings but no outcomes, and `OutcomeSet` reads that as
   * nothing having been ruled on, which carries everything.
   */
  private _rulings(output: ReviewOutput | undefined): ContinuationOutput['outcomes'] | undefined {
    return output && 'outcomes' in output ? (output as ContinuationOutput).outcomes : undefined;
  }

  /** The structured channel is schema-constrained, not schema-guaranteed. */
  private _parseStructured(data: unknown, continuation?: Continuation): ReviewOutput {
    const parsed = (continuation?.rulesOn ? continuationOutputSchema : reviewOutputSchema).safeParse(data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(
        `The model's review did not match the schema: ${issue?.message}${
          issue?.path.length ? ` at ${issue.path.join('.')}` : ''
        }`,
      );
    }
    return parsed.data;
  }
}
