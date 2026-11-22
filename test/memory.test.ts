// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';

import { loadConfig } from '../src/config.js';
import {
  NullMemoryStore,
  PlatformMemoryStore,
  capture,
  createMemoryStore,
  formatMemories,
  recall,
  resolveScope,
} from '../src/memory/index.js';
import type { MemoryRecord, MemoryScope, MemoryStore } from '../src/memory/index.js';
import { runMemoryCommand } from '../src/memory-cli.js';

const SCOPE: MemoryScope = { userId: 'ada', agentId: 'nimbus', runId: 'session-1' };

/** In-memory MemoryStore that records how it was called. */
class FakeMemoryStore implements MemoryStore {
  readonly backend = 'platform' as const;
  enabled = true;
  records: MemoryRecord[] = [];
  calls: { method: string; args: any[] }[] = [];
  failWith?: Error;

  async search(query: string, scope: MemoryScope, options?: any): Promise<MemoryRecord[]> {
    this.calls.push({ method: 'search', args: [query, scope, options] });
    if (this.failWith) throw this.failWith;
    return this.records;
  }
  async add(messages: any[], scope: MemoryScope, options?: any): Promise<MemoryRecord[]> {
    this.calls.push({ method: 'add', args: [messages, scope, options] });
    if (this.failWith) throw this.failWith;
    const written = messages.map((m, i) => ({ id: `m${i}`, memory: m.content }));
    this.records.push(...written);
    return written;
  }
  async list(scope: MemoryScope, options?: any): Promise<MemoryRecord[]> {
    this.calls.push({ method: 'list', args: [scope, options] });
    if (this.failWith) throw this.failWith;
    return this.records;
  }
  async clear(scope: MemoryScope, options?: any): Promise<number> {
    this.calls.push({ method: 'clear', args: [scope, options] });
    if (this.failWith) throw this.failWith;
    const n = this.records.length;
    this.records = [];
    return n;
  }
  async get(id: string): Promise<MemoryRecord | undefined> {
    this.calls.push({ method: 'get', args: [id] });
    return this.records.find((r) => r.id === id);
  }
  async delete(id: string): Promise<void> {
    this.calls.push({ method: 'delete', args: [id] });
    this.records = this.records.filter((r) => r.id !== id);
  }
  async update(id: string, metadata: Record<string, unknown>): Promise<void> {
    this.calls.push({ method: 'update', args: [id, metadata] });
  }
}

const MEMORY_ENV = [
  'MEM0_API_KEY',
  'NIMBUS_MEMORY_BACKEND',
  'NIMBUS_USER_ID',
  'NIMBUS_AGENT_ID',
  'NIMBUS_MEMORY_TOP_K',
  'NIMBUS_MEMORY',
  'NIMBUS_EMBEDDER',
  'NIMBUS_EMBEDDING_MODEL',
  'NIMBUS_EMBEDDING_DIMS',
  'OLLAMA_URL',
];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(MEMORY_ENV.map((k) => [k, process.env[k]]));
  for (const key of MEMORY_ENV) delete process.env[key];
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const run = (tool: any, args: any) => tool.function.execute(args);
const byName = (tools: any[], name: string) => tools.find((t) => t.function?.name === name);

describe('memory config', () => {
  test('falls back to the self-hosted backend when no Mem0 key is present', () => {
    const config = loadConfig({ apiKey: 'k' });
    expect(config.memory.backend).toBe('oss');
    expect(config.memory.enabled).toBe(true);
    // Off by default: what a repository is like is written deliberately through
    // `nimbus context`, typed and cited, rather than extracted from a turn.
    expect(config.memory.autoCapture).toBe(false);
  });

  test('selects the hosted backend when MEM0_API_KEY is set', () => {
    process.env.MEM0_API_KEY = 'mem0-key';
    const config = loadConfig({ apiKey: 'k' });
    expect(config.memory.backend).toBe('platform');
    expect(config.memory.platform.apiKey).toBe('mem0-key');
  });

  test('NIMBUS_MEMORY_BACKEND overrides auto-detection', () => {
    process.env.MEM0_API_KEY = 'mem0-key';
    process.env.NIMBUS_MEMORY_BACKEND = 'oss';
    expect(loadConfig({ apiKey: 'k' }).memory.backend).toBe('oss');
  });

  test('rejects an unknown backend', () => {
    process.env.NIMBUS_MEMORY_BACKEND = 'redis';
    expect(() => loadConfig({ apiKey: 'k' })).toThrow('NIMBUS_MEMORY_BACKEND must be');
  });

  test('NIMBUS_MEMORY=0 disables memory', () => {
    process.env.NIMBUS_MEMORY = '0';
    expect(loadConfig({ apiKey: 'k' }).memory.enabled).toBe(false);
  });

  test('identity comes from the environment and overrides merge one level deep', () => {
    process.env.NIMBUS_USER_ID = 'ada';
    const config = loadConfig({ apiKey: 'k', memory: { topK: 3 } as any });
    expect(config.memory.userId).toBe('ada');
    expect(config.memory.topK).toBe(3);
    // The partial override must not blow away sibling defaults.
    expect(config.memory.agentId).toBe('nimbus');
    expect(config.memory.oss.collectionName).toBe('nimbus');
  });

  test('the oss extractor reads its own OpenRouter key', () => {
    // It used to inherit the agent's. The agent no longer has one to lend —
    // Mem0's fact extractor is the last thing in nimbus that speaks to
    // OpenRouter, so it carries the credential itself.
    const previous = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = 'router-key';
    try {
      expect(loadConfig({ apiKey: 'anthropic-key' }).memory.oss.openRouterApiKey).toBe('router-key');
    } finally {
      if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previous;
    }
  });
});

describe('embedder config', () => {
  test('defaults to local ollama, so the oss backend needs no extra key', () => {
    const { oss } = loadConfig({ apiKey: 'k' }).memory;
    expect(oss.embeddingProvider).toBe('ollama');
    expect(oss.embeddingModel).toBe('nomic-embed-text');
    expect(oss.embeddingDims).toBe(768);
    expect(oss.ollamaUrl).toBe('http://localhost:11434');
  });

  test('switching provider brings its own model and dimensions', () => {
    process.env.NIMBUS_EMBEDDER = 'openai';
    const { oss } = loadConfig({ apiKey: 'k' }).memory;
    expect(oss.embeddingModel).toBe('text-embedding-3-small');
    // Dimensions must follow the provider — Qdrant fixes vector size at
    // collection creation, so inheriting 768 here would fail on first write.
    expect(oss.embeddingDims).toBe(1536);
  });

  test('an explicit model and dimensions survive the provider defaults', () => {
    process.env.NIMBUS_EMBEDDING_MODEL = 'mxbai-embed-large';
    process.env.NIMBUS_EMBEDDING_DIMS = '1024';
    const { oss } = loadConfig({ apiKey: 'k' }).memory;
    expect(oss.embeddingModel).toBe('mxbai-embed-large');
    expect(oss.embeddingDims).toBe(1024);
  });

  test('OLLAMA_URL is honoured', () => {
    process.env.OLLAMA_URL = 'http://ollama:11434';
    expect(loadConfig({ apiKey: 'k' }).memory.oss.ollamaUrl).toBe('http://ollama:11434');
  });

  test('rejects an unknown embedder', () => {
    process.env.NIMBUS_EMBEDDER = 'word2vec';
    expect(() => loadConfig({ apiKey: 'k' })).toThrow('NIMBUS_EMBEDDER must be');
  });
});

describe('store factory', () => {
  test('disabled memory yields a null store', () => {
    const config = loadConfig({ apiKey: 'k' });
    config.memory.enabled = false;
    const store = createMemoryStore(config.memory);
    expect(store.enabled).toBe(false);
    expect(store.backend).toBe('disabled');
    expect(store.reason).toContain('disabled');
  });

  test('the platform backend without a key degrades instead of throwing', () => {
    const config = loadConfig({ apiKey: 'k' });
    config.memory.backend = 'platform';
    config.memory.platform.apiKey = '';
    const store = createMemoryStore(config.memory);
    expect(store.enabled).toBe(false);
    expect(store.reason).toContain('MEM0_API_KEY');
  });

  test('a null store answers every call harmlessly', async () => {
    const store = new NullMemoryStore('off');
    expect(await store.search()).toEqual([]);
    expect(await store.add()).toEqual([]);
    expect(await store.list()).toEqual([]);
    expect(await store.clear()).toBe(0);
  });

  test('resolveScope carries the session as the run id', () => {
    const config = loadConfig({ apiKey: 'k' });
    config.memory.userId = 'ada';
    expect(resolveScope(config, 'session-9')).toEqual({ userId: 'ada', agentId: 'nimbus', runId: 'session-9' });
  });
});

describe('platform adapter wire format', () => {
  // The v3 SDK snake-cases top-level entity fields on add() but passes `filters`
  // through verbatim, so search filters must already be snake_case. Getting this
  // wrong silently returns zero memories, so pin it down.
  function storeWithFakeClient() {
    const store = new PlatformMemoryStore({ apiKey: 'test' });
    const calls: { method: string; args: any[] }[] = [];
    (store as any).client = {
      search: async (...args: any[]) => (calls.push({ method: 'search', args }), { results: [] }),
      add: async (...args: any[]) => (calls.push({ method: 'add', args }), []),
      getAll: async (...args: any[]) => (calls.push({ method: 'getAll', args }), { results: [] }),
      deleteAll: async (...args: any[]) => (calls.push({ method: 'deleteAll', args }), { message: 'ok' }),
    };
    return { store, calls };
  }

  test('search sends snake_case filters and no top-level entity fields', async () => {
    const { store, calls } = storeWithFakeClient();
    await store.search('what do I prefer?', SCOPE, { topK: 5 });

    const [, options] = calls[0]!.args;
    // Filtered by the scope it was given, run id included. A caller that wants
    // everything known about a user asks at user scope rather than passing a
    // scope it hopes will be ignored.
    expect(options.filters).toEqual({ user_id: 'ada', agent_id: 'nimbus', run_id: 'session-1' });
    expect(options.topK).toBe(5);
    expect(options.userId).toBeUndefined();
  });

  test('user scope asks about everything, so it filters on nothing narrower', async () => {
    const { store, calls } = storeWithFakeClient();
    await store.search('what do I prefer?', { userId: 'ada', agentId: 'nimbus' });

    const [, options] = calls[0]!.args;
    expect(options.filters).toEqual({ user_id: 'ada', agent_id: 'nimbus' });
  });

  test('clear deletes within the scope it was given, and no wider', async () => {
    // The difference between forgetting one repository and forgetting
    // everything this agent knows about you. Unfiltered, Mem0 deletes the lot.
    const { store, calls } = storeWithFakeClient();
    await store.clear(SCOPE);

    const deleteAll = calls.find((c) => c.method === 'deleteAll')!;
    expect(deleteAll.args[0]).toMatchObject({ userId: 'ada', agentId: 'nimbus', runId: 'session-1' });
  });

  test('clearing at user scope is the one call that takes everything', async () => {
    const { store, calls } = storeWithFakeClient();
    await store.clear({ userId: 'ada', agentId: 'nimbus' });

    const deleteAll = calls.find((c) => c.method === 'deleteAll')!;
    expect((deleteAll.args[0] as Record<string, unknown>).runId).toBeUndefined();
  });

  test('add sends camelCase entity fields including the run id', async () => {
    const { store, calls } = storeWithFakeClient();
    await store.add([{ role: 'user', content: 'hi' }], SCOPE, { infer: false });

    const [messages, options] = calls[0]!.args;
    expect(messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(options).toMatchObject({ userId: 'ada', agentId: 'nimbus', runId: 'session-1', infer: false });
  });

  test('list scopes to one session when asked', async () => {
    const { store, calls } = storeWithFakeClient();
    await store.list(SCOPE, { runId: 'session-1', limit: 10 });

    const [options] = calls[0]!.args;
    expect(options.filters).toEqual({ user_id: 'ada', agent_id: 'nimbus', run_id: 'session-1' });
    expect(options.pageSize).toBe(10);
  });

  test('list with no limit reads every page, not just the first', async () => {
    // The API pages its answer. Reading one page and stopping made a long
    // scope look shorter than it is, with nothing to say so.
    const { store, calls } = storeWithFakeClient();
    const pages = [
      { results: [{ id: 'a', memory: 'one' }], next: 'page-2' },
      { results: [{ id: 'b', memory: 'two' }], next: null },
    ];
    (store as any).client.getAll = async (...args: any[]) => (calls.push({ method: 'getAll', args }), pages.shift());

    const records = await store.list(SCOPE);
    expect(records.map((r) => r.id)).toEqual(['a', 'b']);
    expect(calls.map((c) => c.args[0].page)).toEqual([1, 2]);
  });

  test('a scope with pages left after the last one it reads is refused, not handed back short', async () => {
    const { store } = storeWithFakeClient();
    (store as any).client.getAll = async () => ({ results: [{ id: 'a', memory: 'one' }], next: 'more' });
    await expect(store.list(SCOPE)).rejects.toThrow('too many to list in full');
  });

  test('clear always passes a scope, since deleteAll refuses an unfiltered call', async () => {
    const { store, calls } = storeWithFakeClient();
    await store.clear(SCOPE);

    const deleteCall = calls.find((c) => c.method === 'deleteAll')!;
    expect(deleteCall.args[0]).toMatchObject({ userId: 'ada', agentId: 'nimbus' });
  });
});

describe('recall and capture', () => {
  test('recall returns memories from the store', async () => {
    const store = new FakeMemoryStore();
    store.records = [{ id: '1', memory: 'prefers pnpm' }];
    expect(await recall(store, 'package manager', SCOPE, { topK: 4 })).toHaveLength(1);
    expect(store.calls[0]!.args[2]).toMatchObject({ topK: 4 });
  });

  test('a failing backend warns and degrades instead of breaking the run', async () => {
    const store = new FakeMemoryStore();
    store.failWith = new Error('mem0 unreachable');
    const warnings: string[] = [];

    expect(await recall(store, 'q', SCOPE, { onWarn: (m) => warnings.push(m) })).toEqual([]);
    expect(await capture(store, [{ role: 'user', content: 'hi' }], SCOPE, { onWarn: (m) => warnings.push(m) })).toEqual(
      [],
    );
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('mem0 unreachable');
  });

  test('a disabled store short-circuits without calling the backend', async () => {
    const store = new NullMemoryStore('off');
    expect(await recall(store, 'q', SCOPE)).toEqual([]);
    expect(await capture(store, [{ role: 'user', content: 'hi' }], SCOPE)).toEqual([]);
  });

  test('an empty exchange is never sent to the backend', async () => {
    const store = new FakeMemoryStore();
    await capture(store, [{ role: 'user', content: '  ' }, { role: 'assistant', content: '' }], SCOPE);
    expect(store.calls).toHaveLength(0);
  });

  test('formatMemories renders a prompt block, and nothing at all when empty', () => {
    expect(formatMemories([])).toBe('');
    const block = formatMemories([{ id: '1', memory: 'prefers pnpm' }]);
    expect(block).toContain('## Memories');
    expect(block).toContain('- prefers pnpm');
  });
});


describe('memory command', () => {
  const captureStdout = () => {
    const chunks: string[] = [];
    const original = process.stdout.write.bind(process.stdout);
    (process.stdout as any).write = (chunk: any) => (chunks.push(String(chunk)), true);
    return { chunks, restore: () => ((process.stdout as any).write = original) };
  };

  test('status reports the backend even when memory is off', async () => {
    const config = loadConfig({ apiKey: 'k' });
    config.memory.enabled = false;
    const out = captureStdout();
    try {
      expect(await runMemoryCommand('status', [], config, { json: true, yes: false })).toBe(0);
    } finally {
      out.restore();
    }
    const status = JSON.parse(out.chunks.join(''));
    expect(status.enabled).toBe(false);
    expect(status.reason).toContain('disabled');
  });

  test('clear refuses to run without --yes', async () => {
    const config = loadConfig({ apiKey: 'k' });
    const errors: string[] = [];
    const originalErr = process.stderr.write.bind(process.stderr);
    (process.stderr as any).write = (chunk: any) => (errors.push(String(chunk)), true);
    try {
      const code = await runMemoryCommand('clear', [], config, { json: false, yes: false });
      expect(code).toBe(1);
    } finally {
      (process.stderr as any).write = originalErr;
    }
    expect(errors.join('')).toContain('--yes');
  });
});
