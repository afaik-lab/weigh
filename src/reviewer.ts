import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentConfig } from './config.js';
import { renderContext, type ReviewContext } from './context.js';
import {
  FindingSet,
  Verdict,
  WorkspaceFiles,
  reviewOutputSchema,
  strictJsonSchema,
  type ReviewOutput,
} from './findings.js';
import { harnessOptions } from './harness.js';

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

  constructor(changed: readonly string[]) {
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

  /** Nothing changed is full coverage, not a division by zero. */
  get ratio(): number {
    return this._changed.size === 0 ? 1 : this._opened.size / this._changed.size;
  }

  describe(): string {
    if (this._changed.size === 0) return 'no changed files';
    const unopened = this.unopened;
    const head = `read ${this._opened.size} of ${this._changed.size} changed files`;
    return unopened.length === 0 ? head : `${head} · unread: ${unopened.join(', ')}`;
  }
}

export interface ReviewUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  cost?: number;
  modelCalls: number;
}

export interface ReviewResult {
  findings: FindingSet;
  summary: string;
  verdict: Verdict;
  coverage: CoverageLedger;
  /**
   * Totals across every call the run made, not just the last one.
   * `getResponse()` reports only the final round, which on a tool loop omits
   * most of what was spent.
   */
  usage: ReviewUsage;
  durationMs: number;
  model: string;
  /**
   * Which of the two output channels the model actually used. Providers differ
   * here and the catalogue's capability flag does not predict it, so this
   * records what happened rather than what was advertised.
   */
  channel: 'report_tool' | 'final_answer';
}

export interface ReviewRunOptions {
  signal?: AbortSignal;
  /** Overrides the configured model for this run. */
  model?: string;
  onEvent?: (event: ReviewEvent) => void;
}

export type ReviewEvent =
  | { type: 'tool_call'; name: string; detail?: string }
  | { type: 'done'; findings: number };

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

    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced?.[1]) candidates.push(fenced[1].trim());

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
  private _instructions(context: ReviewContext): string {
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
      '- needs_work: real problems worth fixing, none of them dangerous.',
      '- approve: nothing to fix, or nothing beyond taste.',
      'Judge the change, not the count — three nits are an approve, and one critical is a block',
      'however small the diff.',
      '',
      'Open the summary with the thing that matters most. Someone who reads one sentence and',
      'stops should still know what it is.',
      '',
      'When you have finished investigating, report every finding with a short summary —',
      'either by calling report_review once, or as your final answer. Do not write the',
      'review as prose. No findings is reported as an empty list, not as silence.',
      '',
      `Repository root: ${context.repo.root}`,
      'Paths you pass to tools are relative to that root.',
    ].join('\n');
  }

  async review(context: ReviewContext, options: ReviewRunOptions = {}): Promise<ReviewResult> {
    const startedAt = Date.now();
    const model = options.model ?? this._config.model;
    const coverage = new CoverageLedger(context.files.map((f) => f.path));

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort);
    if (options.signal?.aborted) controller.abort();

    let result: Extract<SDKMessage, { type: 'result' }> | undefined;
    let text = '';

    try {
      for await (const message of query({
        prompt: renderContext(context),
        options: {
          ...harnessOptions({
            root: context.repo.root,
            instructions: this._instructions(context),
            model,
            maxSteps: this._config.maxSteps,
            maxCost: this._config.maxCost,
            hooks: {
              recorder: coverage,
              ...(options.onEvent && {
                onCall: (name, detail) =>
                  options.onEvent!({ type: 'tool_call', name, ...(detail && { detail }) }),
              }),
            },
          }),
          // The review comes back as a parsed object rather than as prose to
          // be mined for one. The same schema the findings model defines, so
          // there is no second description of a finding to drift from it.
          outputFormat: { type: 'json_schema', schema: strictJsonSchema(reviewOutputSchema) },
          abortController: controller,
        },
      })) {
        if (message.type === 'assistant') {
          for (const block of message.message.content) {
            if (block.type === 'text') text += block.text;
          }
        } else if (message.type === 'result') {
          result = message;
        }
      }
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }

    if (!result) throw new Error('The review ended without a result. This is a bug in the harness.');

    // A run that stopped on its ceilings still did work, and the prose it had
    // written may hold a review. Say which limit was hit either way — silence
    // here reads as a clean review that found nothing.
    const structured = result.subtype === 'success' ? result.structured_output : undefined;
    if (structured === undefined && !text) {
      throw new Error(this._describeFailure(result));
    }

    const output = structured !== undefined ? this._parseStructured(structured) : new ReviewOutputParser().parse(text);
    const findings = FindingSet.from(output.findings, new WorkspaceFiles(context.repo.root)).deduped();

    options.onEvent?.({ type: 'done', findings: findings.size });

    return {
      findings,
      summary: output.summary,
      verdict: Verdict.from(output.verdict, findings),
      coverage,
      usage: this._usage(result),
      durationMs: Date.now() - startedAt,
      model,
      channel: structured !== undefined ? 'report_tool' : 'final_answer',
    };
  }

  /** The structured channel is schema-constrained, not schema-guaranteed. */
  private _parseStructured(data: unknown): ReviewOutput {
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

  private _describeFailure(result: Extract<SDKMessage, { type: 'result' }>): string {
    switch (result.subtype) {
      case 'error_max_turns':
        return `The review hit the ceiling of ${this._config.maxSteps} steps without reporting. Raise --max-steps.`;
      case 'error_max_budget_usd':
        return `The review hit the ceiling of $${this._config.maxCost} without reporting. Raise --max-cost.`;
      default:
        return `The review did not complete: ${result.subtype}${
          'errors' in result && result.errors.length ? ` — ${result.errors[0]}` : ''
        }`;
    }
  }

  /**
   * Totals across every call the run made.
   *
   * `modelUsage` rather than `usage`, because `usage` covers the main loop
   * alone. The SDK makes auxiliary calls of its own — measured: 80k input
   * tokens through Haiku on a single review — and a report that omits them
   * understates what the run cost by more than a rounding error.
   */
  private _usage(result: Extract<SDKMessage, { type: 'result' }>): ReviewUsage {
    const models = Object.values(result.modelUsage ?? {});
    const sum = (pick: (m: (typeof models)[number]) => number | undefined) =>
      models.reduce((total, m) => total + (pick(m) ?? 0), 0);

    const inputTokens = sum((m) => m.inputTokens);
    const outputTokens = sum((m) => m.outputTokens);
    const cachedTokens = sum((m) => m.cacheReadInputTokens);

    return {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens + cachedTokens + sum((m) => m.cacheCreationInputTokens),
      cachedTokens,
      reasoningTokens: sum((m) => m.thinkingTokens),
      cost: result.total_cost_usd,
      // One `query()` call, however many round trips it made inside.
      modelCalls: result.num_turns,
    };
  }
}
