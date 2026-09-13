import { OpenRouter } from '@openrouter/agent';
import type { Item } from '@openrouter/agent';
import { stepCountIs, maxCost } from '@openrouter/agent/stop-conditions';
import type { AgentConfig } from './config.js';
import { createTools } from './tools/index.js';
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
      usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | null | undefined;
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

export async function runAgent(config: AgentConfig, input: string | ChatMessage[], options?: RunOptions) {
  const startedAt = Date.now();
  const repoRoot = options?.repoRoot ?? process.cwd();
  const client = new OpenRouter({ apiKey: config.apiKey });

  const store = options?.memory ?? createMemoryStore(config.memory);
  const scope = resolveScope(config, options?.runId);
  const query = latestUserText(input);
  // A backend that failed on recall will fail identically on capture, so one
  // warning per run is enough — note the failure and skip the second attempt.
  let memoryDegraded = false;
  const onWarn = (message: string) => {
    memoryDegraded = true;
    options?.onEvent?.({ type: 'warning', message });
  };

  // Recall first — the memories become part of the instructions, so this has to
  // settle before the model call goes out.
  const memories = await recall(store, query, scope, {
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

  const result = client.callModel({
    model: config.model,
    instructions,
    input: input as string | Item[],
    tools: createTools(repoRoot),
    stopWhen: [stepCountIs(config.maxSteps), maxCost(config.maxCost)],
  });

  // Wire AbortSignal → result.cancel() so the underlying network stream
  // actually closes (not just the iterator we're about to walk). Also
  // handle the pre-aborted case: addEventListener('abort') does not fire
  // for signals already in the aborted state.
  const onAbort = () => result.cancel();
  options?.signal?.addEventListener('abort', onAbort);
  if (options?.signal?.aborted) result.cancel();

  // Draining getTextStream concurrently with getItemsStream reads the
  // stream dry, so getResponse().outputText ends up empty. We accumulate
  // text deltas here as a source of truth for the final text.
  let accumulatedText = '';

  try {
    if (options?.onEvent) {
      // Run two streams concurrently: getTextStream for text deltas (no
      // bookkeeping required) and getItemsStream filtered to tool events.
      // The SDK's ReusableReadableStream allows concurrent consumption.
      const callNames = new Map<string, string>();

      const streamText = async () => {
        for await (const delta of result.getTextStream()) {
          if (options?.signal?.aborted) break;
          options.onEvent!({ type: 'text', delta });
          accumulatedText += delta;
        }
      };

      const streamTools = async () => {
        for await (const item of result.getItemsStream()) {
          if (options?.signal?.aborted) break;
          if (item.type === 'function_call') {
            callNames.set(item.callId, item.name);
            if (item.status === 'completed') {
              const args = (() => {
                try {
                  return item.arguments ? JSON.parse(item.arguments) : {};
                } catch {
                  return {};
                }
              })();
              options.onEvent!({ type: 'tool_call', name: item.name, callId: item.callId, args });
            }
          } else if (item.type === 'function_call_output') {
            const out = typeof item.output === 'string' ? item.output : JSON.stringify(item.output);
            options.onEvent!({
              type: 'tool_result',
              name: callNames.get(item.callId) ?? 'unknown',
              callId: item.callId,
              output: out.length > 200 ? out.slice(0, 200) + '...' : out,
            });
            // Signal a turn boundary; consumers (e.g. CLI text mode) can
            // render a separator. Keeps presentation out of agent.ts.
            options.onEvent!({ type: 'turn_end' });
          } else if (item.type === 'reasoning') {
            const text = item.summary?.map((s: { text: string }) => s.text).join('') ?? '';
            if (text) options.onEvent!({ type: 'reasoning', delta: text });
          }
        }
      };

      await Promise.all([streamText(), streamTools()]);
    }

    const response = await result.getResponse();
    const text = accumulatedText || (response.outputText ?? '');

    // Capture after the run so Mem0 extracts from a completed exchange. Awaited,
    // not fire-and-forget: a CLI process exits the moment this returns.
    if (config.memory.autoCapture && !options?.signal?.aborted && !memoryDegraded) {
      const written = await capture(
        store,
        [
          { role: 'user', content: query },
          { role: 'assistant', content: text },
        ],
        scope,
        { metadata: { model: config.model, repoRoot }, onWarn },
      );
      if (store.enabled) {
        options?.onEvent?.({ type: 'memory_capture', count: written.length, backend: store.backend });
      }
    }

    const durationMs = Date.now() - startedAt;
    options?.onEvent?.({ type: 'done', usage: response.usage, durationMs });
    return { text, usage: response.usage, output: response.output, durationMs, memories };
  } finally {
    options?.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Retry on 429/5xx — but ONLY if no tool calls have been executed yet.
 * Once a mutating tool (file_write, shell, etc.) has run, replaying the
 * whole agent from the initial prompt would double-execute side effects.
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
