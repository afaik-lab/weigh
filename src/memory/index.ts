// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { userInfo } from 'os';
import type { AgentConfig, MemorySettings } from '../config.js';
import { PlatformMemoryStore } from './platform.js';
import { OssMemoryStore } from './oss.js';
import type {
  AddOptions,
  ListOptions,
  MemoryMessage,
  MemoryRecord,
  MemoryScope,
  MemoryStore,
  SearchOptions,
} from './types.js';

export * from './types.js';
export { PlatformMemoryStore } from './platform.js';
export { OssMemoryStore } from './oss.js';
export { ComposeFile } from './compose-file.js';

/** Stand-in used whenever memory is off or unconfigured. Every call is a no-op. */
export class NullMemoryStore implements MemoryStore {
  readonly backend = 'disabled' as const;
  readonly enabled = false;
  readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }

  async search(): Promise<MemoryRecord[]> {
    return [];
  }
  async add(): Promise<MemoryRecord[]> {
    return [];
  }
  async list(): Promise<MemoryRecord[]> {
    return [];
  }
  async clear(): Promise<number> {
    return 0;
  }
  async get(): Promise<MemoryRecord | undefined> {
    return undefined;
  }
  async delete(): Promise<void> {}
  async update(): Promise<void> {}
}

export function defaultUserId(): string {
  try {
    return process.env.USER || userInfo().username || 'default';
  } catch {
    return 'default';
  }
}

export function resolveScope(config: AgentConfig, runId?: string): MemoryScope {
  return {
    userId: config.memory.userId,
    agentId: config.memory.agentId,
    ...(runId && { runId }),
  };
}

/**
 * Build the configured store. Never throws — a backend that cannot be
 * constructed degrades to a NullMemoryStore carrying the reason, so a missing
 * key turns memory off instead of taking the whole run down.
 */
export function createMemoryStore(settings: MemorySettings): MemoryStore {
  if (!settings.enabled) return new NullMemoryStore('memory is disabled');

  try {
    if (settings.backend === 'platform') {
      if (!settings.platform.apiKey) {
        return new NullMemoryStore('MEM0_API_KEY is not set (platform backend)');
      }
      return new PlatformMemoryStore(settings.platform);
    }

    return new OssMemoryStore({
      collectionName: settings.oss.collectionName,
      qdrantUrl: settings.oss.qdrantUrl,
      ...(settings.oss.qdrantApiKey && { qdrantApiKey: settings.oss.qdrantApiKey }),
      openRouterApiKey: settings.oss.openRouterApiKey,
      extractionModel: settings.oss.extractionModel,
      embeddingProvider: settings.oss.embeddingProvider,
      embeddingModel: settings.oss.embeddingModel,
      embeddingDims: settings.oss.embeddingDims,
      ollamaUrl: settings.oss.ollamaUrl,
      ...(settings.oss.openAiApiKey && { openAiApiKey: settings.oss.openAiApiKey }),
      ...(settings.oss.overrides && { overrides: settings.oss.overrides }),
    });
  } catch (err: any) {
    return new NullMemoryStore(err?.message ?? String(err));
  }
}

/**
 * Recall for the automatic pre-run injection. Memory is an enhancement, so a
 * backend that is down warns and returns nothing rather than failing the run.
 * Callers that need to know a search failed — `weigh memory search`, which is
 * about the store itself — go to the store directly.
 */
export async function recall(
  store: MemoryStore,
  query: string,
  scope: MemoryScope,
  options: SearchOptions & { onWarn?: (message: string) => void } = {},
): Promise<MemoryRecord[]> {
  if (!store.enabled) return [];
  const { onWarn, ...searchOptions } = options;
  try {
    return await store.search(query, scope, searchOptions);
  } catch (err: any) {
    onWarn?.(`memory recall failed: ${err?.message ?? err}`);
    return [];
  }
}

/** Post-run capture. Same degrade-don't-fail contract as recall(). */
export async function capture(
  store: MemoryStore,
  messages: MemoryMessage[],
  scope: MemoryScope,
  options: AddOptions & { onWarn?: (message: string) => void } = {},
): Promise<MemoryRecord[]> {
  if (!store.enabled) return [];
  const { onWarn, ...addOptions } = options;
  // Nothing useful is extracted from an empty exchange, and the API rejects it.
  if (messages.every((m) => !m.content.trim())) return [];
  try {
    return await store.add(messages, scope, addOptions);
  } catch (err: any) {
    onWarn?.(`memory capture failed: ${err?.message ?? err}`);
    return [];
  }
}

export type { AddOptions, ListOptions, MemoryMessage, MemoryRecord, MemoryScope, MemoryStore, SearchOptions };
