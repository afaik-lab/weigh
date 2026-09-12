import { tool } from '@openrouter/agent/tool';
import { z } from 'zod';
import type { MemoryScope, MemoryStore } from '../memory/types.js';

const MAX_RESULTS = 25;

/**
 * Model-facing memory tools.
 *
 * These are built per run because they close over the store and the scope
 * (user, agent, session) — the model never sees or chooses an identity, so it
 * cannot read or write another user's memories.
 *
 * Unlike the automatic recall/capture path, these surface failures to the model
 * as `{ error }` so it can decide whether to retry or carry on without them.
 */
export function createMemoryTools(store: MemoryStore, scope: MemoryScope) {
  const memorySearchTool = tool({
    name: 'memory_search',
    description:
      'Search your long-term memory of this user for relevant facts, preferences, and past decisions. ' +
      'The most relevant memories are already injected into your context at the start of each run — use this ' +
      'when you need something older, narrower, or on a topic the initial recall would have missed. ' +
      'Returns memories ordered by relevance.',
    inputSchema: z.object({
      query: z.string().describe('What to recall, phrased as the subject you want memories about'),
      limit: z.number().optional().describe(`Maximum memories to return (default 10, max ${MAX_RESULTS})`),
    }),
    execute: async ({ query, limit }) => {
      if (!store.enabled) return { error: `Memory is unavailable: ${store.reason ?? 'disabled'}` };
      try {
        const records = await store.search(query, scope, {
          topK: Math.min(limit ?? 10, MAX_RESULTS),
        });
        return {
          memories: records.map((r) => ({
            memory: r.memory,
            ...(r.score !== undefined && { score: Number(r.score.toFixed(3)) }),
            ...(r.createdAt && { createdAt: r.createdAt }),
          })),
          count: records.length,
        };
      } catch (err: any) {
        return { error: `Memory search failed: ${err?.message ?? err}` };
      }
    },
  });

  const memoryAddTool = tool({
    name: 'memory_add',
    description:
      'Store a durable fact about this user in long-term memory, available in every future session. ' +
      'Use it for stable preferences, decisions, and context the user would expect you to remember — ' +
      '"prefers pnpm over npm", "deploys from the release branch". ' +
      'Do NOT use it for transient detail: file contents, command output, or scratch work for the current task. ' +
      'Write one self-contained fact per call, phrased so it still makes sense with no other context.',
    inputSchema: z.object({
      content: z.string().min(1).describe('The fact to remember, as one self-contained sentence'),
      category: z
        .string()
        .optional()
        .describe('Optional grouping label, e.g. "preferences", "project", "workflow"'),
    }),
    execute: async ({ content, category }) => {
      if (!store.enabled) return { error: `Memory is unavailable: ${store.reason ?? 'disabled'}` };
      try {
        // infer:false — the model already distilled this into a fact, so store
        // it verbatim instead of paying for a second extraction pass.
        const written = await store.add([{ role: 'assistant', content }], scope, {
          infer: false,
          metadata: { source: 'memory_add', ...(category && { category }) },
        });
        return { stored: true, memories: written.length, content };
      } catch (err: any) {
        return { error: `Memory write failed: ${err?.message ?? err}` };
      }
    },
  });

  return [memorySearchTool, memoryAddTool];
}
