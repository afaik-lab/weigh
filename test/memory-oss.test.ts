// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';

import { OssMemoryStore } from '../src/memory/oss.js';
import type { MemoryScope } from '../src/memory/index.js';

/**
 * Real round-trip against mem0ai/oss and a live Qdrant — the only way to prove
 * the part that unit tests cannot see: that our snake_case filters genuinely
 * scope reads to the right user, agent, and session.
 *
 * Needs Qdrant on :6333 (`docker compose up -d qdrant`); skips itself when
 * that is not running, so `bun test` stays green without Docker.
 *
 * A deterministic bag-of-words embedder stands in for OpenAI, and every write
 * uses infer:false, which skips fact extraction and so never calls an LLM. No
 * network beyond Qdrant, no API keys, no spend.
 */

const QDRANT_URL = process.env.QDRANT_URL ?? 'http://localhost:6333';
const DIMS = 64;

function embed(text: string): number[] {
  const vector = new Array(DIMS).fill(0);
  for (const word of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    let hash = 0;
    for (let i = 0; i < word.length; i++) hash = (hash * 31 + word.charCodeAt(i)) >>> 0;
    vector[hash % DIMS] += 1;
  }
  const norm = Math.hypot(...vector) || 1;
  return vector.map((v) => v / norm);
}

const fakeEmbedder = {
  embedQuery: async (text: string) => embed(text),
  embedDocuments: async (texts: string[]) => texts.map(embed),
};

let qdrantUp = false;
const collections: string[] = [];

beforeAll(async () => {
  try {
    const response = await fetch(`${QDRANT_URL}/readyz`, { signal: AbortSignal.timeout(2000) });
    qdrantUp = response.ok;
  } catch {
    qdrantUp = false;
  }
  if (!qdrantUp) {
    console.warn(`[skip] Qdrant not reachable at ${QDRANT_URL} — run: docker compose up -d qdrant`);
  }
});

afterAll(async () => {
  if (!qdrantUp) return;
  for (const name of collections) {
    // mem0 creates a companion "<collection>_entities" alongside each one.
    for (const target of [name, `${name}_entities`]) {
      await fetch(`${QDRANT_URL}/collections/${target}`, { method: 'DELETE' }).catch(() => {});
    }
  }
});

function storeFor(suffix: string) {
  const collectionName = `nimbus-test-${suffix}`;
  collections.push(collectionName);
  return new OssMemoryStore({
    collectionName,
    qdrantUrl: QDRANT_URL,
    openRouterApiKey: 'unused',
    extractionModel: 'unused',
    embeddingProvider: 'openai',
    embeddingModel: 'unused',
    embeddingDims: DIMS,
    ollamaUrl: 'http://localhost:11434',
    overrides: {
      embedder: { provider: 'langchain', config: { model: fakeEmbedder } },
    },
  });
}

const ada: MemoryScope = { userId: 'ada', agentId: 'nimbus', runId: 'session-a' };

/** bun:test has no runtime skip, so each case guards on the probe. */
const ifQdrant = (name: string, fn: () => Promise<void>) =>
  test(name, async () => {
    if (!qdrantUp) return;
    await fn();
  });

describe('oss adapter round-trip (requires Qdrant)', () => {
  ifQdrant('writes a memory and finds it again by relevance', async () => {
    const store = storeFor('roundtrip');
    const written = await store.add([{ role: 'assistant', content: 'prefers pnpm over npm' }], ada, { infer: false });
    expect(written).toHaveLength(1);
    expect(written[0]!.memory).toBe('prefers pnpm over npm');

    const found = await store.search('pnpm', ada, { topK: 5 });
    expect(found.map((m) => m.memory)).toContain('prefers pnpm over npm');
  });

  ifQdrant('memories are scoped to their user', async () => {
    const store = storeFor('scoping');
    const grace: MemoryScope = { userId: 'grace', agentId: 'nimbus' };

    await store.add([{ role: 'assistant', content: 'ada deploys on fridays' }], ada, { infer: false });
    await store.add([{ role: 'assistant', content: 'grace deploys on mondays' }], grace, { infer: false });

    expect((await store.list(ada)).map((m) => m.memory)).toEqual(['ada deploys on fridays']);
    expect((await store.list(grace)).map((m) => m.memory)).toEqual(['grace deploys on mondays']);
  });

  ifQdrant('list narrows to a single session when given a run id', async () => {
    const store = storeFor('sessions');
    const first: MemoryScope = { userId: 'ada', agentId: 'nimbus', runId: 'run-1' };
    const second: MemoryScope = { userId: 'ada', agentId: 'nimbus', runId: 'run-2' };

    await store.add([{ role: 'assistant', content: 'from the first session' }], first, { infer: false });
    await store.add([{ role: 'assistant', content: 'from the second session' }], second, { infer: false });

    // Unscoped: the user's whole history across both sessions.
    expect(await store.list({ userId: 'ada', agentId: 'nimbus' })).toHaveLength(2);
    // Scoped: just the one run.
    expect((await store.list(first, { runId: 'run-1' })).map((m) => m.memory)).toEqual(['from the first session']);
  });

  ifQdrant('a record says which scope it was stored under', async () => {
    // The field that tells a claim about one repository apart from one that
    // holds everywhere. It arrives as `run_id`, snake-cased and lifted out of
    // the payload, so for a while every record came back claiming no scope at
    // all — and a read at user scope, which filters on nothing narrower, could
    // not tell the two apart.
    const store = storeFor('scope-echo');
    const everyone: MemoryScope = { userId: 'ada', agentId: 'nimbus' };
    const scoped: MemoryScope = { ...everyone, runId: 'repo:app-1234' };

    await store.add([{ role: 'assistant', content: 'one class per file' }], scoped, { infer: false });
    await store.add([{ role: 'assistant', content: 'nits are not worth a comment' }], everyone, { infer: false });

    const everything = await store.list(everyone);
    expect(everything.find((m) => m.memory === 'one class per file')!.runId).toBe('repo:app-1234');
    expect(everything.find((m) => m.memory === 'nits are not worth a comment')!.runId).toBeUndefined();
  });

  ifQdrant('one agent cannot see another agent memories', async () => {
    const store = storeFor('agents');
    await store.add([{ role: 'assistant', content: 'written by nimbus' }], ada, { infer: false });
    expect(await store.list({ userId: 'ada', agentId: 'other-agent' })).toHaveLength(0);
  });

  ifQdrant('clear removes the scope and reports the count', async () => {
    const store = storeFor('clearing');
    await store.add([{ role: 'assistant', content: 'temporary fact' }], ada, { infer: false });
    expect(await store.list(ada)).toHaveLength(1);

    expect(await store.clear(ada)).toBe(1);
    expect(await store.list(ada)).toHaveLength(0);
  });

  ifQdrant('get finds one memory by id and says who it belongs to', async () => {
    // What `context remove` checks before it deletes: the delete is by id
    // alone, so the owner fields are the only thing keeping it in scope.
    const store = storeFor('get');
    const scoped: MemoryScope = { ...ada, runId: 'repo:app-1234' };
    const [written] = await store.add([{ role: 'assistant', content: 'one class per file' }], scoped, { infer: false });

    const found = await store.get(written!.id);
    expect(found).toMatchObject({ id: written!.id, memory: 'one class per file', userId: 'ada', agentId: 'nimbus', runId: 'repo:app-1234' });
  });

  ifQdrant('get answers nothing for an id that is not there, or could not be', async () => {
    const store = storeFor('get-missing');
    await store.add([{ role: 'assistant', content: 'something, so the collection exists' }], ada, { infer: false });
    expect(await store.get('00000000-0000-0000-0000-000000000000')).toBeUndefined();
    // Qdrant answers an id it cannot parse with a 400, not a miss.
    expect(await store.get('not-an-id')).toBeUndefined();
  });

  ifQdrant('delete removes one memory and leaves the one beside it', async () => {
    const store = storeFor('delete-one');
    const [wrong] = await store.add([{ role: 'assistant', content: 'a wrong claim' }], ada, { infer: false });
    await store.add([{ role: 'assistant', content: 'a right claim' }], ada, { infer: false });

    await store.delete(wrong!.id);
    expect((await store.list(ada)).map((m) => m.memory)).toEqual(['a right claim']);
    expect(await store.get(wrong!.id)).toBeUndefined();
  });

  ifQdrant('list with no limit returns everything, not the first twenty', async () => {
    // mem0 stops at 20 when it is not told otherwise, and says nothing. The
    // first priming run wrote 24 claims and `context list` showed 20.
    const store = storeFor('list-all');
    for (let i = 0; i < 25; i++) {
      await store.add([{ role: 'assistant', content: `fact ${i}` }], ada, { infer: false });
    }
    expect(await store.list(ada)).toHaveLength(25);
    expect(await store.list(ada, { limit: 5 })).toHaveLength(5);
  });

  ifQdrant('update replaces metadata and keeps the text, the id and the scope', async () => {
    const store = storeFor('update');
    const scoped: MemoryScope = { ...ada, runId: 'repo:app-1234' };
    const [written] = await store.add([{ role: 'assistant', content: 'one class per file' }], scoped, {
      infer: false,
      metadata: { nimbus: 'claim', kind: 'convention' },
    });

    await store.update(written!.id, { nimbus: 'claim', kind: 'convention', verified: { commit: 'abc', at: 'now' } });
    const back = await store.get(written!.id);
    expect(back).toMatchObject({ id: written!.id, memory: 'one class per file', runId: 'repo:app-1234', userId: 'ada' });
    expect(back!.metadata).toMatchObject({ kind: 'convention', verified: { commit: 'abc', at: 'now' } });
  });

  ifQdrant('memories outlive the process that wrote them', async () => {
    await storeFor('durable').add([{ role: 'assistant', content: 'persisted in qdrant' }], ada, { infer: false });
    // A fresh store against the same collection — this is the "long-term" part.
    const reopened = await storeFor('durable').list(ada);
    expect(reopened.map((m) => m.memory)).toContain('persisted in qdrant');
  });
});
