import { OpenRouter } from '@openrouter/agent';
import { tool } from '@openrouter/agent/tool';
import { hasToolCall, maxCost, stepCountIs } from '@openrouter/agent/stop-conditions';
import { z } from 'zod';
import type { AgentConfig } from './config.js';
import { renderContext, type ReviewContext } from './context.js';
import { FindingSet, Verdict, WorkspaceFiles, reviewOutputSchema, type ReviewOutput } from './findings.js';
import { createTools } from './tools/index.js';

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
 * What a tool call was pointed at, in one line.
 *
 * Only what identifies the call: a reader watching a run wants to know which
 * file is being opened, not the pagination arguments around it.
 */
export function describeCall(name: string, rawArguments: string | undefined): string | undefined {
  if (!rawArguments) return undefined;
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(rawArguments);
  } catch {
    // A model that garbles its arguments still made a call worth showing.
    return undefined;
  }
  const path = typeof args.path === 'string' ? args.path : undefined;
  const pattern = typeof args.pattern === 'string' ? args.pattern : undefined;
  if (pattern) return path ? `${pattern}  in ${path}` : pattern;
  return path;
}


/**
 * Reads whatever the model sent back.
 *
 * Two channels are offered — a JSON-schema-constrained final answer and a
 * report tool — because neither is reliable on its own. Measured through
 * OpenRouter: Sonnet 5 honours the schema and returns clean JSON but will not
 * call the tool; Haiku 4.5 ignores the schema and answers in markdown, but does
 * call the tool. A model that does neither still usually emits the object
 * inside prose or a fence, and recovering it beats discarding a review that was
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
 * Collects the review, and is the reason the run ends.
 *
 * The obvious channel is `text.format` with a JSON schema, and it was the first
 * attempt. Measured through OpenRouter: Sonnet 5 honours it and returns clean
 * JSON, while Haiku 4.5 ignores it completely and answers in markdown — from
 * which no amount of brace-matching recovers a review. Tool calling is the one
 * capability every model here already demonstrates, since the same run reads
 * files with it, so the review comes back as tool arguments and the schema is
 * enforced by the tool rather than by the provider's goodwill.
 */
class ReviewReport {
  private _received: ReviewOutput | undefined;

  get output(): ReviewOutput | undefined {
    return this._received;
  }

  tool() {
    return tool({
      name: 'report_review',
      description:
        'Submit the completed review. Call this exactly once, after you have finished investigating. This is the only way to report findings — prose written outside this tool is discarded.',
      inputSchema: reviewOutputSchema,
      execute: async (output) => {
        // Last call wins: a model that corrects itself should be taken at its
        // final word rather than its first.
        this._received = output;
        return { received: true, findings: output.findings.length };
      },
    });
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

  /**
   * Reports each completed tool call as the model makes it.
   *
   * Never rejects. It is watched by a `Promise.all` that the review also
   * depends on, so a failure here would take the review down with it — and a
   * run that produced findings but could not narrate itself is still a good
   * run. The same catch covers the case where the model call fails: this
   * reader is left waiting on a stream nobody will close, and its eventual
   * error must not surface as an unhandled rejection.
   */
  private async _streamCalls(
    result: { getItemsStream(): AsyncIterable<any> },
    onEvent: (event: ReviewEvent) => void,
  ): Promise<void> {
    try {
      for await (const item of result.getItemsStream()) {
        if (item.type !== 'function_call' || item.status !== 'completed') continue;
        const detail = describeCall(item.name, item.arguments);
        onEvent({ type: 'tool_call', name: item.name, ...(detail && { detail }) });
      }
    } catch {
      // Progress is commentary. Losing it is not losing the review.
    }
  }

  async review(context: ReviewContext, options: ReviewRunOptions = {}): Promise<ReviewResult> {
    const startedAt = Date.now();
    const model = options.model ?? this._config.model;
    const client = new OpenRouter({ apiKey: this._config.apiKey });
    const coverage = new CoverageLedger(context.files.map((f) => f.path));
    const report = new ReviewReport();

    const result = client.callModel({
      model,
      instructions: this._instructions(context),
      input: renderContext(context),
      tools: [...createTools(context.repo.root, coverage), report.tool()] as const,
      stopWhen: [
        // Reporting is the natural end of a review; the ceilings are what stop
        // one that never gets there.
        hasToolCall('report_review'),
        stepCountIs(this._config.maxSteps),
        maxCost(this._config.maxCost),
      ],
      // Both channels, because neither is reliable alone. Measured through
      // OpenRouter: Sonnet 5 honours this format and returns clean JSON but
      // will not call the report tool; Haiku 4.5 ignores the format entirely
      // and answers in markdown, but does call the tool. Offering both means
      // the review survives whichever habit the model has, and the parser
      // below takes whichever arrived.
      text: {
        format: {
          type: 'json_schema',
          name: 'review',
          strict: true,
          schema: z.toJSONSchema(reviewOutputSchema) as Record<string, unknown>,
        },
      },
    });

    const onAbort = () => result.cancel();
    options.signal?.addEventListener('abort', onAbort);
    if (options.signal?.aborted) result.cancel();

    try {
      // getText() drives the run to completion, and is also the fallback below.
      // outputText on the response object is undefined on this SDK, which would
      // turn a perfectly good review into "the model returned nothing".
      //
      // The item stream is drained alongside it rather than after, because
      // "after" is when the run has already finished and there is nothing left
      // to report the progress of. The SDK's stream is reusable, so both
      // consumers see every item. Only started when someone is listening: an
      // unwatched run should not pay for a second reader.
      const text = options.onEvent
        ? (await Promise.all([result.getText(), this._streamCalls(result, options.onEvent)]))[0]
        : await result.getText();
      const viaTool = report.output !== undefined;
      const output = report.output ?? new ReviewOutputParser().parse(text);
      const findings = FindingSet.from(output.findings, new WorkspaceFiles(context.repo.root)).deduped();

      options.onEvent?.({ type: 'done', findings: findings.size });

      return {
        findings,
        summary: output.summary,
        verdict: Verdict.from(output.verdict, findings),
        coverage,
        usage: await result.getUsage(),
        durationMs: Date.now() - startedAt,
        model,
        channel: viaTool ? 'report_tool' : 'final_answer',
      };
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }
  }


}
