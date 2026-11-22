// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { Spend, type ReviewUsage } from '../src/usage.js';

const result = {
  modelUsage: {
    'claude-sonnet-5': {
      inputTokens: 1_000,
      outputTokens: 400,
      cacheReadInputTokens: 200,
      cacheCreationInputTokens: 50,
      thinkingTokens: 120,
    },
    'claude-haiku-4-5': { inputTokens: 80_000, outputTokens: 20 },
  },
  total_cost_usd: 0.0912,
  num_turns: 7,
};

describe('what a finished call spent', () => {
  test('counts every model the run used, not just the one that was asked for', () => {
    // Measured: 80k input tokens through Haiku on a single Sonnet review. A
    // report that shows only the main loop understates the run by more than a
    // rounding error, which is why this reads modelUsage and not usage.
    const spend = Spend.fromResult(result);
    expect(spend.inputTokens).toBe(81_000);
    expect(spend.outputTokens).toBe(420);
    expect(spend.cachedTokens).toBe(200);
    expect(spend.reasoningTokens).toBe(120);
  });

  test('the total includes what was written to cache as well as read from it', () => {
    expect(Spend.fromResult(result).totalTokens).toBe(81_000 + 420 + 200 + 50);
  });

  test('cost and call count come from the result, not from counting messages', () => {
    expect(Spend.fromResult(result).cost).toBe(0.0912);
    expect(Spend.fromResult(result).modelCalls).toBe(7);
  });

  test('a result with no accounting on it reads as zeros, not as a crash', () => {
    expect(Spend.fromResult({}).totalTokens).toBe(0);
    expect(Spend.fromResult({}).cost).toBeUndefined();
  });
});

describe('what a call that never finished spent', () => {
  const spent = new Map([
    ['msg_1', { input: 900, output: 100, cacheRead: 40, cacheWrite: 10 }],
    ['msg_2', { input: 1_200, output: 300, cacheRead: 0, cacheWrite: 0 }],
  ]);

  test('sums the messages that did arrive', () => {
    const spend = Spend.fromMessages(spent);
    expect(spend.inputTokens).toBe(2_100);
    expect(spend.outputTokens).toBe(400);
    expect(spend.totalTokens).toBe(2_100 + 400 + 40 + 10);
    expect(spend.modelCalls).toBe(2);
  });

  test('reports no cost rather than inventing one', () => {
    // The SDK prices a run in the result message, and this is the path where
    // there is no result message. A ceiling is not a price.
    expect(Spend.fromMessages(spent).cost).toBeUndefined();
  });

  test('a message re-sent as it streams is counted once', () => {
    const streamed = new Map([['msg_1', { input: 900, output: 250, cacheRead: 0, cacheWrite: 0 }]]);
    expect(Spend.fromMessages(streamed).modelCalls).toBe(1);
    expect(Spend.fromMessages(streamed).outputTokens).toBe(250);
  });
});

describe('two calls, one account', () => {
  const priced = (cost: number | undefined): ReviewUsage => ({
    inputTokens: 100,
    outputTokens: 50,
    totalTokens: 160,
    cachedTokens: 10,
    reasoningTokens: 5,
    ...(cost !== undefined && { cost }),
    modelCalls: 2,
  });

  test('tokens and calls add up across the review and the refute pass', () => {
    const merged = Spend.merge(priced(0.05), priced(0.02));
    expect(merged.inputTokens).toBe(200);
    expect(merged.totalTokens).toBe(320);
    expect(merged.reasoningTokens).toBe(10);
    expect(merged.modelCalls).toBe(4);
  });

  test('costs add up when both parts have one', () => {
    expect(Spend.merge(priced(0.05), priced(0.02)).cost).toBeCloseTo(0.07, 10);
  });

  test('a part with no price does not erase the price of the part that has one', () => {
    // A refute pass that threw has no cost — the SDK bills in the result
    // message and a throw produces none. Dropping the whole figure would
    // throw away the review's price, which is usually most of it. The footer
    // says the pass did not finish, beside the number it is missing from.
    expect(Spend.merge(priced(0.05), priced(undefined)).cost).toBe(0.05);
  });

  test('nothing priced at all reports no price', () => {
    expect(Spend.merge(priced(undefined), priced(undefined)).cost).toBeUndefined();
  });

  test('merging one thing is that thing', () => {
    expect(Spend.merge(priced(0.05))).toEqual(priced(0.05));
  });

  test('a pass that never ran contributes nothing', () => {
    expect(Spend.merge(priced(0.05), Spend.none())).toEqual(priced(0.05));
  });
});
