// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentConfig } from './config.js';
import { harnessOptions } from './harness.js';
import { refreshCatalogue } from './models.js';
import { Spend, type ReviewUsage } from './usage.js';
import { capture, createMemoryStore, formatMemories, recall, resolveScope } from './memory/index.js';
import type { MemoryStore } from './memory/index.js';

export type ChatMessage = { role: 'user' | 'assistant' | 'system'; content: string };

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; name: string; callId: string; args: Record<string, unknown> }
  | { type: 'tool_result'; name: string; callId: string; output: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'memory_recall'; count: number; backend: string }
  | { type: 'memory_capture'; count: number; backend: string }
  | { type: 'warning'; message: string }
  | { type: 'turn_end' }
  | {
      type: 'done';
      /** Null when the run produced no result message — a ceiling, or a fault. */
      usage: ReviewUsage | null;
      durationMs: number;
    };

export interface RunOptions {
  onEvent?: (event: AgentEvent) => void;
  signal?: AbortSignal;
  /** Pre-built store. Omit and one is created from config. */
  memory?: MemoryStore;
  /** Session id, recorded as the memory's run scope. */
  runId?: string;
  /**
   * The repository under review. Tools are rooted here and confined to it, and
   * the system prompt names it. Defaults to the working directory, which is
   * right for a library caller already standing in the repo and wrong for every
   * other case — the CLI resolves a target and passes it explicitly.
   */
  repoRoot?: string;
}

/** Recall keys off the newest user turn, not the whole replayed history. */
function latestUserText(input: string | ChatMessage[]): string {
  if (typeof input === 'string') return input;
  for (let i = input.length - 1; i >= 0; i--) {
    if (input[i]!.role === 'user') return input[i]!.content;
  }
  return '';
}

/**
 * Replays a conversation as the SDK's streaming input.
 *
 * The SDK takes either one prompt or an async iterable of user messages, and
 * has no notion of a replayed assistant turn — it keeps its own transcript.
 * A resumed nimbus session therefore arrives as the history rendered into a
 * single opening message rather than as alternating turns. Lossier than
 * `resume`, and deliberate: nimbus's transcripts are its own, readable without
 * the SDK, and are what `nimbus sessions` operates on.
 */
function asPrompt(input: string | ChatMessage[]): string {
  if (typeof input === 'string') return input;
  if (input.length === 1) return input[0]!.content;
  return input.map((m) => `${m.role}: ${m.content}`).join('\n\n');
}

export async function runAgent(config: AgentConfig, input: string | ChatMessage[], options?: RunOptions) {
  const startedAt = Date.now();
  const repoRoot = options?.repoRoot ?? process.cwd();

  const store = options?.memory ?? createMemoryStore(config.memory);
  // Two scopes, because reading and writing want different ones. A memory is
  // written under the run that produced it, so it can be traced back; it is
  // recalled across every run, because that is the whole point of the long-term
  // axis. One scope for both would narrow recall to the session that was still
  // being typed.
  const scope = resolveScope(config, options?.runId);
  const recallScope = resolveScope(config);
  const query_ = latestUserText(input);
  // A backend that failed on recall will fail identically on capture, so one
  // warning per run is enough — note the failure and skip the second attempt.
  let memoryDegraded = false;
  const onWarn = (message: string) => {
    memoryDegraded = true;
    options?.onEvent?.({ type: 'warning', message });
  };

  // Recall first — the memories become part of the instructions, so this has to
  // settle before the model call goes out.
  const memories = await recall(store, query_, recallScope, {
    topK: config.memory.topK,
    ...(config.memory.threshold !== undefined && { threshold: config.memory.threshold }),
    onWarn,
  });
  if (store.enabled) {
    options?.onEvent?.({ type: 'memory_recall', count: memories.length, backend: store.backend });
  }

  const instructions = [formatMemories(memories), config.systemPrompt.replace('{repoRoot}', repoRoot)]
    .filter(Boolean)
    .join('\n\n');

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options?.signal?.addEventListener('abort', onAbort);
  if (options?.signal?.aborted) controller.abort();

  let text = '';
  let result: Extract<SDKMessage, { type: 'result' }> | undefined;
  const seen = new Set<string>();

  const run = query({
    prompt: asPrompt(input),
    options: {
      ...harnessOptions({
        root: repoRoot,
        instructions,
        model: config.model,
        effort: config.effort,
        maxSteps: config.maxSteps,
        maxCost: config.maxCost,
        hooks: {
          ...(options?.onEvent && {
            onCall: (name, detail) =>
              options.onEvent!({ type: 'tool_call', name, callId: '', args: detail ? { detail } : {} }),
          }),
        },
      }),
      // The controller is what actually cancels: without handing it to the
      // SDK, aborting only stops memory capture afterwards while the stream
      // runs to completion. `harnessOptions` has no field for it because a
      // run's isolation and its lifetime are separate concerns.
      abortController: controller,
    },
  });

  // Free: answered before the stream is consumed, on a subprocess that exists
  // either way. Keeps a short model name pointing at the current model.
  refreshCatalogue(run);

  try {
    for await (const message of run) {
      if (message.type === 'assistant') {
        for (const block of message.message.content) {
          // Assistant messages arrive whole and are re-sent as the turn grows,
          // so a naive append prints the same paragraph several times. Emit
          // each block once, keyed on what it says.
          if (block.type === 'text') {
            if (seen.has(block.text)) continue;
            seen.add(block.text);
            text += block.text;
            options?.onEvent?.({ type: 'text', delta: block.text });
          } else if (block.type === 'thinking' && block.thinking) {
            if (seen.has(block.thinking)) continue;
            seen.add(block.thinking);
            options?.onEvent?.({ type: 'reasoning', delta: block.thinking });
          }
        }
        options?.onEvent?.({ type: 'turn_end' });
      } else if (message.type === 'user') {
        // A user message mid-run is a tool result being handed back.
        for (const block of (message as SDKUserMessage).message.content ?? []) {
          if (typeof block === 'string' || block.type !== 'tool_result') continue;
          const out = typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
          options?.onEvent?.({
            type: 'tool_result',
            name: 'tool',
            callId: block.tool_use_id ?? '',
            output: out.length > 200 ? out.slice(0, 200) + '...' : out,
          });
        }
      } else if (message.type === 'result') {
        result = message;
        if (message.subtype === 'success' && !text) text = message.result;
      }
    }
  } finally {
    options?.signal?.removeEventListener('abort', onAbort);
  }

  // Capture after the run so Mem0 extracts from a completed exchange. Awaited,
  // not fire-and-forget: a CLI process exits the moment this returns.
  if (config.memory.autoCapture && !options?.signal?.aborted && !memoryDegraded) {
    const written = await capture(
      store,
      [
        { role: 'user', content: query_ },
        { role: 'assistant', content: text },
      ],
      scope,
      { metadata: { model: config.model, repoRoot }, onWarn },
    );
    if (store.enabled) {
      options?.onEvent?.({ type: 'memory_capture', count: written.length, backend: store.backend });
    }
  }

  // `Spend.fromResult`, the same accounting a review reports, rather than
  // `result.usage`. That field covers the main loop alone: the SDK makes
  // auxiliary calls of its own — measured at 80k input tokens through Haiku on
  // one run — and reading it here produced figures like 10 input tokens for a
  // run that had just read a six-hundred-line file. It also carries the cost,
  // which was absent entirely.
  const usage = result ? Spend.fromResult(result) : null;

  const durationMs = Date.now() - startedAt;
  options?.onEvent?.({ type: 'done', usage, durationMs });
  return { text, usage, output: result, durationMs, memories };
}

/**
 * Retry on 429/5xx, and only while no tool has executed yet.
 *
 * The guard predates the read-only tool surface, when replaying a run could
 * repeat a write. Nothing in the request mutates now, so what it buys is
 * narrower and still worth having: a run that has already read half a
 * repository has already been paid for, and replaying it from the prompt
 * spends that again for the same answer.
 */
export async function runAgentWithRetry(
  config: AgentConfig,
  input: string | ChatMessage[],
  options?: RunOptions & { maxRetries?: number },
) {
  for (let attempt = 0, max = options?.maxRetries ?? 3; attempt <= max; attempt++) {
    let toolCallsMade = 0;
    const wrappedOptions = {
      ...options,
      onEvent: (event: AgentEvent) => {
        if (event.type === 'tool_call') toolCallsMade++;
        options?.onEvent?.(event);
      },
    };
    try {
      return await runAgent(config, input, wrappedOptions);
    } catch (err: any) {
      const s = err?.status ?? err?.statusCode;
      const retryable = s === 429 || (s >= 500 && s < 600);
      if (!retryable || attempt === max || toolCallsMade > 0) throw err;
      await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 30000)));
    }
  }
  throw new Error('Unreachable');
}
