// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export interface ReviewUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  cost?: number;
  modelCalls: number;
}

/** What one assistant message reported, keyed so a restream is not counted twice. */
export interface MessageSpend {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** As much of the SDK's result message as the accounting has an opinion about. */
interface ResultAccounting {
  modelUsage?: Record<
    string,
    {
      inputTokens?: number;
      outputTokens?: number;
      cacheReadInputTokens?: number;
      cacheCreationInputTokens?: number;
      thinkingTokens?: number;
    }
  >;
  total_cost_usd?: number;
  num_turns?: number;
}

/**
 * What a run spent, from whichever source has it.
 *
 * Its own file because a review is no longer one model call. The reviewer's
 * call and the refute pass's call each report their own totals, and a footer
 * that shows one of them is not a footer about the review — it is a footer
 * about half of it, printed without saying so.
 */
export class Spend {
  /**
   * Totals from a result message.
   *
   * `modelUsage` rather than `usage`, because `usage` covers the main loop
   * alone. The SDK makes auxiliary calls of its own — measured: 80k input
   * tokens through Haiku on a single review — and a report that omits them
   * understates what the run cost by more than a rounding error.
   */
  static fromResult(result: ResultAccounting): ReviewUsage {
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
      modelCalls: result.num_turns ?? 0,
    };
  }

  /**
   * Totals from the running tally, for a call that never produced a result.
   *
   * No cost: the SDK prices a run in the result message, and this is the path
   * where there is no result message. Reporting the ceiling as the figure
   * would be inventing a number — "cost unreported" is true instead.
   */
  static fromMessages(spent: ReadonlyMap<string, MessageSpend>): ReviewUsage {
    const all = [...spent.values()];
    const sum = (pick: (m: MessageSpend) => number) => all.reduce((total, m) => total + pick(m), 0);

    const inputTokens = sum((m) => m.input);
    const outputTokens = sum((m) => m.output);
    const cachedTokens = sum((m) => m.cacheRead);

    return {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens + cachedTokens + sum((m) => m.cacheWrite),
      cachedTokens,
      reasoningTokens: 0,
      modelCalls: all.length,
    };
  }

  /** Nothing spent, because nothing was called. */
  static none(): ReviewUsage {
    return {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      modelCalls: 0,
    };
  }

  /**
   * Several calls, one account.
   *
   * The cost needs a decision, because a call that threw has no price: the
   * SDK bills in the result message and a throw produces none. The sum here
   * is of the prices that exist, and it is `undefined` only when no part
   * reported one at all.
   *
   * That understates a review whose second call failed after spending money,
   * and the alternative understates it worse. Dropping the whole figure
   * because one part of it is unknown throws away the price of the part that
   * is known — which is usually the review itself, and usually most of it.
   * What keeps this honest is the line above it: a pass that did not finish
   * says so in the footer, beside the number it is missing from.
   */
  static merge(...parts: readonly ReviewUsage[]): ReviewUsage {
    const sum = (pick: (u: ReviewUsage) => number) => parts.reduce((total, u) => total + pick(u), 0);
    const priced = parts.filter((u) => u.cost !== undefined);

    return {
      inputTokens: sum((u) => u.inputTokens),
      outputTokens: sum((u) => u.outputTokens),
      totalTokens: sum((u) => u.totalTokens),
      cachedTokens: sum((u) => u.cachedTokens),
      reasoningTokens: sum((u) => u.reasoningTokens),
      ...(priced.length > 0 && { cost: priced.reduce((total, u) => total + u.cost!, 0) }),
      modelCalls: sum((u) => u.modelCalls),
    };
  }
}
