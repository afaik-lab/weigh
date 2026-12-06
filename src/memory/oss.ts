// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type {
  AddOptions,
  ListOptions,
  MemoryMessage,
  MemoryRecord,
  MemoryScope,
  MemoryStore,
  SearchOptions,
} from './types.js';

/** Partial mem0ai/oss MemoryConfig — merged last, over everything below. */
export type OssOverrides = Record<string, any>;

export interface OssOptions {
  collectionName: string;
  qdrantUrl: string;
  qdrantApiKey?: string;
  /** Reused for fact extraction via OpenRouter. */
  openRouterApiKey?: string;
  extractionModel: string;
  embeddingProvider: 'ollama' | 'openai';
  embeddingModel: string;
  embeddingDims: number;
  ollamaUrl: string;
  /** Only needed when embeddingProvider is 'openai'. */
  openAiApiKey?: string;
  overrides?: OssOverrides;
}

/**
 * Self-hosted adapter (mem0ai/oss), backed by Qdrant.
 *
 * Two of mem0's defaults are unusable here and are replaced deliberately:
 *
 *   - The default `memory` vector store and `sqlite` history store both load
 *     better-sqlite3, a native module Bun cannot dlopen. Qdrant's client is
 *     plain HTTP and the `memory` history provider is in-process, so neither
 *     needs a native build.
 *   - Fact extraction goes through OpenRouter (the OpenAI provider honours
 *     `baseURL`), reusing the key the agent already has.
 *
 * Embeddings default to a local Ollama, which keeps the whole store key-free
 * and on-machine; OpenRouter serves no embeddings, so the alternative would be
 * a second vendor credential.
 */
export class OssMemoryStore implements MemoryStore {
  readonly backend = 'oss' as const;
  readonly enabled = true;
  private options: OssOptions;
  private memory: any;

  constructor(options: OssOptions) {
    this.options = options;
  }

  /**
   * Built on first use rather than in the constructor: the client probes the
   * embedder and opens a Qdrant connection, and a run that never touches
   * memory should neither pay for that nor fail on it.
   */
  private async client() {
    if (this.memory) return this.memory;

    // Not mem0ai/oss directly: see untracked-memory.ts for why.
    const { UntrackedMemory } = await import('./untracked-memory.js');
    const o = this.options;

    if (o.embeddingProvider === 'openai' && !o.openAiApiKey && !o.overrides?.embedder) {
      throw new Error(
        'The openai embedder needs OPENAI_API_KEY. Either set it, or switch to the local ' +
          'embedder with WEIGH_EMBEDDER=ollama (weigh memory compose | docker compose -f - up -d ollama).',
      );
    }

    this.memory = new UntrackedMemory({
      llm: {
        provider: 'openai',
        config: {
          apiKey: o.openRouterApiKey,
          baseURL: 'https://openrouter.ai/api/v1',
          model: o.extractionModel,
        },
      },
      embedder:
        o.embeddingProvider === 'ollama'
          ? {
              provider: 'ollama',
              // mem0 pulls the model on first use if the daemon does not have it;
              // docker compose pre-pulls so that never lands mid-run.
              config: {
                url: o.ollamaUrl,
                model: o.embeddingModel,
                embeddingDims: o.embeddingDims,
              },
            }
          : {
              provider: 'openai',
              config: { apiKey: o.openAiApiKey, model: o.embeddingModel },
            },
      vectorStore: {
        provider: 'qdrant',
        config: {
          collectionName: o.collectionName,
          url: o.qdrantUrl,
          dimension: o.embeddingDims,
          ...(o.qdrantApiKey && { apiKey: o.qdrantApiKey }),
        },
      },
      // In-process, so no better-sqlite3. History is an audit log of memory
      // edits; the memories themselves live in Qdrant and outlive the process.
      historyStore: { provider: 'memory', config: {} },
      ...o.overrides,
    });
    return this.memory;
  }

  /**
   * Turns transport-level failures into something actionable. A refused
   * connection here means a container is down, not that memory is broken.
   */
  private async guard<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (err: any) {
      const message = String(err?.message ?? err);
      if (/ECONNREFUSED|fetch failed|Failed to fetch|ENOTFOUND|network/i.test(message)) {
        const o = this.options;
        const service =
          /11434/.test(message) || o.embeddingProvider === 'ollama'
            ? `Ollama (${o.ollamaUrl})`
            : `Qdrant (${o.qdrantUrl})`;
        throw new Error(`${service} is not reachable — run: weigh memory compose | docker compose -f - up -d. (${message})`);
      }
      throw err;
    }
  }

  async search(query: string, scope: MemoryScope, options: SearchOptions = {}): Promise<MemoryRecord[]> {
    return this.guard(async () => {
      const memory = await this.client();
      const result = await memory.search(query, {
        filters: scopeFilters(scope, scope.runId),
        ...(options.topK !== undefined && { topK: options.topK }),
        ...(options.threshold !== undefined && {
          threshold: options.threshold,
        }),
        // The score mem0 returns adds keyword and entity matches to the vector
        // similarity and divides by the most those could sum to, so the same
        // pair scores differently from one store to the next. `explain` hands
        // back the similarity alone, which is what `threshold` filters on.
        explain: true,
      });
      return (result?.results ?? []).map(toRecord);
    });
  }

  async add(
    messages: MemoryMessage[],
    scope: MemoryScope,
    options: AddOptions = {},
  ): Promise<MemoryRecord[]> {
    return this.guard(async () => {
      const memory = await this.client();
      const result = await memory.add(messages, {
        userId: scope.userId,
        agentId: scope.agentId,
        ...(scope.runId && { runId: scope.runId }),
        ...(options.metadata && { metadata: options.metadata }),
        ...(options.infer !== undefined && { infer: options.infer }),
      });
      return (result?.results ?? []).filter((m: any) => m.event !== 'NOOP').map(toRecord);
    });
  }

  async list(scope: MemoryScope, options: ListOptions = {}): Promise<MemoryRecord[]> {
    return this.guard(async () => {
      const memory = await this.client();
      // Without a topK, mem0 returns the first 20 and says nothing, and it has
      // no paging to ask for the rest. So "no limit" is asked for as a ceiling
      // no scope comes near: a list that is quietly short reads as "that is
      // everything", and recall reads a branch's thread through here in full.
      // One past the ceiling, so a scope that reaches it is told apart from
      // one that fits, and refused rather than handed back short.
      const result = await memory.getAll({
        filters: scopeFilters(scope, options.runId ?? scope.runId),
        topK: options.limit ?? EVERYTHING + 1,
      });
      const records = (result?.results ?? []).map(toRecord);
      if (options.limit === undefined && records.length > EVERYTHING) {
        throw new Error(`more than ${EVERYTHING} memories in this scope — too many to list in full`);
      }
      return records;
    });
  }

  async clear(scope: MemoryScope, options: { runId?: string } = {}): Promise<number> {
    return this.guard(async () => {
      const memory = await this.client();
      // The scope narrows the delete, exactly as it narrows a read. Dropping it
      // here would turn "forget what you know about this repository" into
      // "forget everything about this user", which is the one mistake in this
      // file that cannot be undone.
      const runId = options.runId ?? scope.runId;
      const existing = await this.list(scope, runId ? { runId } : {});
      await memory.deleteAll({
        userId: scope.userId,
        agentId: scope.agentId,
        ...(runId && { runId }),
      });
      return existing.length;
    });
  }

  async get(id: string): Promise<MemoryRecord | undefined> {
    // Qdrant keys a point by UUID or by integer, and answers anything else
    // with a 400 rather than "not found". An id it cannot hold is not in it.
    if (!POINT_ID.test(id)) return undefined;
    return this.guard(async () => {
      const memory = await this.client();
      const item = await memory.get(id);
      return item ? toRecord(item) : undefined;
    });
  }

  async delete(id: string): Promise<void> {
    return this.guard(async () => {
      const memory = await this.client();
      await memory.delete(id);
    });
  }

  async update(id: string, metadata: Record<string, unknown>): Promise<void> {
    return this.guard(async () => {
      const memory = await this.client();
      await memory.update(id, { metadata });
    });
  }
}

/** What "no limit" asks mem0 for. */
const EVERYTHING = 10_000;

/** What Qdrant accepts as a point id: a UUID, or an unsigned integer. */
const POINT_ID = /^(?:[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}|\d+)$/i;

/** OSS SearchFilters are snake_case, matching the hosted platform's. */
function scopeFilters(scope: MemoryScope, runId?: string): Record<string, string> {
  return {
    user_id: scope.userId,
    agent_id: scope.agentId,
    ...(runId && { run_id: runId }),
  };
}

function toRecord(item: any): MemoryRecord {
  // `run_id` is where it actually arrives: mem0's oss `getAll` lifts the
  // identity keys out of the payload in snake case and excludes them from the
  // metadata it hands back. Reading only `runId` meant every record came back
  // without the scope it was stored under, which is the one field that says
  // whether a claim belongs to a repository or holds everywhere.
  const runId = item.run_id ?? item.runId ?? item.metadata?.run_id ?? item.metadata?.runId;
  // Lifted out the same way, and only by `get`: a filtered read leaves them off.
  const userId = item.user_id ?? item.userId;
  const agentId = item.agent_id ?? item.agentId;
  return {
    id: item.id,
    memory: item.memory ?? '',
    ...(item.score !== undefined && { score: item.score }),
    ...(item.score_details?.semanticScore !== undefined && { similarity: item.score_details.semanticScore }),
    ...(item.createdAt && {
      createdAt: new Date(item.createdAt).toISOString(),
    }),
    ...(runId && { runId }),
    ...(userId && { userId }),
    ...(agentId && { agentId }),
    ...(item.metadata && { metadata: item.metadata }),
  };
}
