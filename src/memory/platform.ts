// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Must come before mem0ai: it reads its telemetry switch at load time.
import './telemetry-off.js';
// Named, not default: mem0ai's exports map points the `import` condition at its
// CJS declarations, where the default export resolves to a namespace rather
// than a constructable class.
import { MemoryClient } from 'mem0ai';
import type {
  AddOptions,
  ListOptions,
  MemoryMessage,
  MemoryRecord,
  MemoryScope,
  MemoryStore,
  SearchOptions,
} from './types.js';

export interface PlatformOptions {
  apiKey: string;
  host?: string;
}

/**
 * Hosted Mem0 Platform adapter (api.mem0.ai).
 *
 * Two casing conventions collide in the v3 SDK and it is easy to get wrong:
 * `add()` and `deleteAll()` take camelCase entity fields at the top level
 * (`userId`) and snake_case them for the wire, but `search()` and `getAll()`
 * pass `filters` through VERBATIM and reject top-level entity fields outright.
 * So filters must be written snake_case (`user_id`) by hand.
 */
export class PlatformMemoryStore implements MemoryStore {
  readonly backend = 'platform' as const;
  readonly enabled = true;
  private client: MemoryClient;

  constructor(options: PlatformOptions) {
    if (!options.apiKey) throw new Error('MEM0_API_KEY is required for the platform memory backend.');
    this.client = new MemoryClient({
      apiKey: options.apiKey,
      ...(options.host && { host: options.host }),
    });
  }

  async search(query: string, scope: MemoryScope, options: SearchOptions = {}): Promise<MemoryRecord[]> {
    const response = await this.client.search(query, {
      filters: scopeFilters(scope, scope.runId),
      ...(options.topK !== undefined && { topK: options.topK }),
      ...(options.threshold !== undefined && { threshold: options.threshold }),
    });
    return (response?.results ?? []).map(toRecord);
  }

  async add(messages: MemoryMessage[], scope: MemoryScope, options: AddOptions = {}): Promise<MemoryRecord[]> {
    const written = await this.client.add(messages, {
      userId: scope.userId,
      agentId: scope.agentId,
      ...(scope.runId && { runId: scope.runId }),
      ...(options.metadata && { metadata: options.metadata }),
      ...(options.infer !== undefined && { infer: options.infer }),
    });
    // NOOP events mean Mem0 saw nothing new worth keeping — not a write.
    return (written ?? []).filter((m: any) => m.event !== 'NOOP').map(toRecord);
  }

  /**
   * One page when a limit is given, and every page when not.
   *
   * The API pages its answer, so a single call with no page size returns the
   * first page alone. A list that is quietly short reads as "that is
   * everything", and recall reads a branch's thread through here in full.
   */
  async list(scope: MemoryScope, options: ListOptions = {}): Promise<MemoryRecord[]> {
    const filters = scopeFilters(scope, options.runId ?? scope.runId);
    if (options.limit !== undefined) {
      const response = await this.client.getAll({ filters, pageSize: options.limit });
      return (response?.results ?? []).map(toRecord);
    }
    const records: MemoryRecord[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = await this.client.getAll({ filters, page, pageSize: PAGE_SIZE });
      records.push(...(response?.results ?? []).map(toRecord));
      if (!response?.next) return records;
    }
    // Still more after the last page. Returning what was read would be the
    // same quiet shortfall, so say it cannot be read whole.
    throw new Error(`more than ${MAX_PAGES * PAGE_SIZE} memories in this scope — too many to list in full`);
  }

  async clear(scope: MemoryScope, options: { runId?: string } = {}): Promise<number> {
    // deleteAll refuses an unfiltered call, so the scope always goes with it —
    // and the scope's own run id narrows it the same way it narrows a read.
    // Without that, "forget what you know about this repository" deletes
    // everything this agent knows about the user.
    const runId = options.runId ?? scope.runId;
    const existing = await this.list(scope, { runId });
    await this.client.deleteAll({
      userId: scope.userId,
      agentId: scope.agentId,
      ...(runId && { runId }),
    });
    return existing.length;
  }

  async get(id: string): Promise<MemoryRecord | undefined> {
    try {
      return toRecord(await this.client.get(id));
    } catch (err: any) {
      // A missing id is a 404, and one the API cannot parse a 400. Both mean
      // there is no such memory; anything else is the service failing.
      if (err?.errorCode === 'HTTP_404' || err?.errorCode === 'HTTP_400') return undefined;
      throw err;
    }
  }

  async delete(id: string): Promise<void> {
    await this.client.delete(id);
  }

  async update(id: string, metadata: Record<string, unknown>): Promise<void> {
    await this.client.update(id, { metadata });
  }
}

/** Memories per page when listing everything, and how many pages at most. */
const PAGE_SIZE = 100;
const MAX_PAGES = 100;

/** Search/getAll filters are sent verbatim, so they must be snake_case. */
function scopeFilters(scope: MemoryScope, runId?: string): Record<string, string> {
  return {
    user_id: scope.userId,
    agent_id: scope.agentId,
    ...(runId && { run_id: runId }),
  };
}

function toRecord(memory: any): MemoryRecord {
  return {
    id: memory.id,
    // v3 returns the text on `memory`; older/add responses nest it under `data`.
    memory: memory.memory ?? memory.data?.memory ?? '',
    ...(memory.score !== undefined && { score: memory.score }),
    ...(memory.createdAt && { createdAt: new Date(memory.createdAt).toISOString() }),
    // Both spellings: the hosted client returns camelCase on some routes and
    // the API's own snake_case on others.
    ...((memory.runId ?? memory.run_id) && { runId: memory.runId ?? memory.run_id }),
    ...((memory.userId ?? memory.user_id) && { userId: memory.userId ?? memory.user_id }),
    ...((memory.agentId ?? memory.agent_id) && { agentId: memory.agentId ?? memory.agent_id }),
    ...(memory.metadata && { metadata: memory.metadata }),
  };
}
