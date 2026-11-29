// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { AgentConfig } from './config.js';
import { ComposeFile, createMemoryStore, resolveScope } from './memory/index.js';
import type { MemoryRecord } from './memory/index.js';

export const MEMORY_VERBS = ['status', 'list', 'search', 'clear', 'compose'] as const;
export type MemoryVerb = (typeof MEMORY_VERBS)[number];

export function isMemoryVerb(value: string | undefined): value is MemoryVerb {
  return MEMORY_VERBS.includes(value as MemoryVerb);
}

export interface MemoryCommandOptions {
  json: boolean;
  limit?: number;
  session?: string;
  yes: boolean;
}

/**
 * `weigh memory <verb>` — inspect and prune what the agent has remembered.
 * Long-term memory you cannot read or clear is a liability, so this is part of
 * the integration rather than an afterthought.
 */
export async function runMemoryCommand(
  verb: MemoryVerb,
  args: string[],
  config: AgentConfig,
  options: MemoryCommandOptions,
): Promise<number> {
  // Before the store: printing the file that starts the self-hosted backend
  // must work when that backend is not running yet.
  if (verb === 'compose') {
    process.stdout.write(ComposeFile.read());
    return 0;
  }

  const store = createMemoryStore(config.memory);
  const scope = resolveScope(config, options.session);
  const emit = (payload: unknown, text: () => string) => {
    if (options.json) process.stdout.write(JSON.stringify(payload) + '\n');
    else process.stdout.write(text() + '\n');
  };

  if (verb === 'status') {
    const status = {
      enabled: store.enabled,
      backend: store.backend,
      userId: scope.userId,
      agentId: scope.agentId,
      autoCapture: config.memory.autoCapture,
      topK: config.memory.topK,
      ...(store.reason && { reason: store.reason }),
    };
    emit(status, () =>
      [
        `backend      ${status.backend}${store.enabled ? '' : ` (${store.reason})`}`,
        `user         ${status.userId}`,
        `agent        ${status.agentId}`,
        `auto-capture ${status.autoCapture ? 'on' : 'off'}`,
        `recall top-k ${status.topK}`,
      ].join('\n'),
    );
    return 0;
  }

  if (!store.enabled) {
    const message = `Memory is unavailable: ${store.reason}`;
    if (options.json) process.stdout.write(JSON.stringify({ type: 'error', message }) + '\n');
    else process.stderr.write(`Error: ${message}\n`);
    return 1;
  }

  switch (verb) {
    case 'list': {
      const records = await store.list(scope, {
        ...(options.session && { runId: options.session }),
        ...(options.limit !== undefined && { limit: options.limit }),
      });
      emit({ memories: records, count: records.length }, () => renderRecords(records));
      return 0;
    }

    case 'search': {
      const query = args.join(' ').trim();
      if (!query) {
        process.stderr.write('Error: weigh memory search needs a query.\n');
        return 1;
      }
      const records = await store.search(query, scope, {
        ...(options.limit !== undefined && { topK: options.limit }),
      });
      emit({ query, memories: records, count: records.length }, () => renderRecords(records));
      return 0;
    }

    case 'clear': {
      // Irreversible and unattended, so it never runs on an implicit yes.
      if (!options.yes) {
        const target = options.session ? `session ${options.session}` : `user ${scope.userId}`;
        process.stderr.write(
          `Refusing to clear memories for ${target} without --yes.\n` +
            `Review them first with: weigh memory list${options.session ? ` --session ${options.session}` : ''}\n`,
        );
        return 1;
      }
      const removed = await store.clear(scope, options.session ? { runId: options.session } : {});
      emit({ cleared: removed }, () => `Cleared ${removed} memor${removed === 1 ? 'y' : 'ies'}.`);
      return 0;
    }
  }
}

function renderRecords(records: MemoryRecord[]): string {
  if (records.length === 0) return 'No memories found.';
  return records
    .map((r) => {
      const meta = [
        r.score !== undefined ? `score ${r.score.toFixed(3)}` : null,
        r.createdAt ? r.createdAt.slice(0, 10) : null,
        r.runId ? `session ${r.runId}` : null,
      ]
        .filter(Boolean)
        .join('  ');
      return `• ${r.memory}${meta ? `\n  ${meta}` : ''}`;
    })
    .join('\n');
}
