import { describe, expect, test } from 'bun:test';
import { loadConfig } from '../src/config.js';
import { Claim, Knowledge } from '../src/knowledge/index.js';
import type { MemoryMessage, MemoryRecord, MemoryScope, MemoryStore } from '../src/memory/index.js';
import { Scope } from '../src/memory/scope.js';
import { repoSlug } from '../src/target.js';

const claim = {
  kind: 'invariant',
  statement: 'All Volvo API calls go through VolvoAuthService',
  evidence: ['apps/api/src/auth/volvo-auth.service.ts:1-40'],
  confidence: 0.9,
};

describe('the three scopes', () => {
  test('a repository is named the same way everywhere', () => {
    // The stored review and the memory about a repository have to agree about
    // which repository they mean, so there is one rule and both read it.
    expect(Scope.repo('/code/app').id).toBe(`repo:${repoSlug('/code/app')}`);
    expect(Scope.target('/code/app', 'feat/total').id).toBe(`local:${repoSlug('/code/app')}@feat/total`);
  });

  test('two checkouts of one project are two repositories', () => {
    expect(Scope.repo('/code/app').id).not.toBe(Scope.repo('/elsewhere/app').id);
  });

  test('user scope filters on nothing narrower than you', () => {
    const scope = Scope.user();
    expect(scope.isUser).toBe(true);
    expect(scope.for(loadConfig()).runId).toBeUndefined();
    expect(String(scope)).toBe('user');
  });

  test('a scope carries the configured identity with it', () => {
    const resolved = Scope.repo('/code/app').for(loadConfig({ model: 'claude-sonnet-5' }));
    expect(resolved.agentId).toBe('nimbus');
    expect(resolved.runId).toStartWith('repo:app-');
  });
});

describe('a claim', () => {
  test('fills in what a writer left out', () => {
    const parsed = Claim.parse({ kind: 'convention', statement: 'DTOs are validated at the edge', evidence: ['a.ts'] }, new Date('2026-10-20T10:00:00.000Z'));
    expect(parsed.confidence).toBe(0.7);
    expect(parsed.source).toBe('priming');
    expect(parsed.at).toBe('2026-10-20T10:00:00.000Z');
  });

  test('is stamped with the commit it was written at, unless the writer named one', () => {
    // What tells a claim that went stale from one that never held: the code it
    // cites can be read at that commit.
    expect(Claim.parse(claim, new Date(), 'abc123').commit).toBe('abc123');
    expect(Claim.parse({ ...claim, provenance: { commit: 'def456' } }, new Date(), 'abc123').commit).toBe('def456');
    expect(Claim.parse(claim).commit).toBeUndefined();
  });

    test('refuses one that cites nothing', () => {
    // The guard the whole design rests on: context goes stale silently, and a
    // claim nobody can check is worse than no context at all.
    expect(() => Claim.parse({ ...claim, evidence: [] })).toThrow(/context claim/);
  });

  test('refuses a kind it does not have', () => {
    expect(() => Claim.parse({ ...claim, kind: 'vibes' })).toThrow(/context claim/);
    expect(() => Claim.parse({ statement: 'no kind at all', evidence: ['a.ts'] })).toThrow();
  });

  test('refuses a confidence outside 0 to 1', () => {
    expect(() => Claim.parse({ ...claim, confidence: 2 })).toThrow();
  });

  test('round-trips through what the store holds', () => {
    const parsed = Claim.parse(claim);
    const record: MemoryRecord = { id: 'm1', memory: parsed.text(), metadata: parsed.metadata() };
    const read = Claim.fromRecord(record)!;
    expect(read.kind).toBe('invariant');
    expect(read.statement).toBe(claim.statement);
    expect(read.evidence).toEqual(claim.evidence);
    expect(read.confidence).toBe(0.9);
    expect(read.id).toBe('m1');
  });

  test('the stored text is the embedding surface, not the statement', () => {
    // What gets embedded is the only part of a claim a vector search can see,
    // so the paths travel with the sentence: a hunk that touches the auth
    // service has the file name in it, and the statement alone did not.
    expect(Claim.parse(claim).text()).toBe(
      `invariant: ${claim.statement}\napps/api/src/auth/volvo-auth.service.ts`,
    );
  });

  test('the statement is read back from the metadata, not parsed out of the text', () => {
    const parsed = Claim.parse(claim);
    const read = Claim.fromRecord({ id: 'm1', memory: parsed.text(), metadata: parsed.metadata() })!;
    expect(read.statement).toBe(claim.statement);
  });

  test('a claim stored before the statement had a field of its own still reads back', () => {
    // 3.3 wrote the statement as the whole text. Dropping those would be
    // throwing away knowledge because a field arrived after it was written.
    const { statement, ...rest } = Claim.parse(claim).metadata();
    const read = Claim.fromRecord({ id: 'm1', memory: `invariant: ${claim.statement}`, metadata: rest })!;
    expect(read.statement).toBe(claim.statement);
  });

  test('a memory that is not a claim is left alone', () => {
    // The prompt path has been writing free text into the same backend. Reading
    // it back as a claim would invent evidence and a confidence for it.
    expect(Claim.fromRecord({ id: 'm2', memory: 'Ricardo prefers short commit messages' })).toBeUndefined();
    expect(Claim.fromRecord({ id: 'm3', memory: 'x', metadata: { kind: 'invariant' } })).toBeUndefined();
  });
});

describe('what a claim governs', () => {
  function governing(applies: string[]) {
    return Claim.parse({ ...claim, applies });
  }

  test('a house rule holds everywhere, and is never matched by path', () => {
    const rule = governing(['*']);
    expect(rule.isHouseRule).toBe(true);
    expect(rule.appliesTo('anything/at/all.rb')).toBe(true);
  });

  test('a claim with no globs is found by similarity alone', () => {
    // The marker is deliberate rather than a default: unglobbed-means-always
    // does not survive a store with a few hundred claims in it.
    const quiet = Claim.parse(claim);
    expect(quiet.isHouseRule).toBe(false);
    expect(quiet.appliesTo('src/a.ts')).toBe(false);
  });

  test('a double star crosses directories, and matches none of them too', () => {
    const rule = governing(['src/**/*.ts']);
    expect(rule.appliesTo('src/a/b/c.ts')).toBe(true);
    expect(rule.appliesTo('src/a.ts')).toBe(true);
    expect(rule.appliesTo('test/a.ts')).toBe(false);
    expect(rule.appliesTo('src/a.tsx')).toBe(false);
  });

  test('a single star stays inside one segment', () => {
    const rule = governing(['src/*.ts']);
    expect(rule.appliesTo('src/a.ts')).toBe(true);
    expect(rule.appliesTo('src/nested/a.ts')).toBe(false);
  });

  test('braces stand for the globs they expand to', () => {
    const rule = governing(['**/*.{ts,tsx}']);
    expect(rule.appliesTo('apps/web/page.tsx')).toBe(true);
    expect(rule.appliesTo('src/a.ts')).toBe(true);
    expect(rule.appliesTo('src/a.js')).toBe(false);
  });

  test('a dot is a dot, not any character', () => {
    expect(governing(['src/a.ts']).appliesTo('src/axts')).toBe(false);
  });

  test('globs survive the round trip through the store', () => {
    const rule = governing(['apps/api/**']);
    const read = Claim.fromRecord({ id: 'm1', memory: rule.text(), metadata: rule.metadata() })!;
    expect(read.applies).toEqual(['apps/api/**']);
    expect(read.appliesTo('apps/api/src/main.ts')).toBe(true);
  });
});

describe('the typed way in and out of the store', () => {
  function fake(records: MemoryRecord[] = []) {
    const calls: { method: string; scope: MemoryScope; args: unknown[] }[] = [];
    const store: MemoryStore = {
      backend: 'oss',
      enabled: true,
      async search(query: string, scope: MemoryScope, options?: unknown) {
        calls.push({ method: 'search', scope, args: [query, options] });
        return records;
      },
      async add(messages: MemoryMessage[], scope: MemoryScope, options?: unknown) {
        calls.push({ method: 'add', scope, args: [messages, options] });
        return [];
      },
      async list(scope: MemoryScope, options?: unknown) {
        calls.push({ method: 'list', scope, args: [options] });
        return records;
      },
      async clear(scope: MemoryScope) {
        calls.push({ method: 'clear', scope, args: [] });
        return records.length;
      },
      async get() {
        return undefined;
      },
      async delete() {},
    };
    return { knowledge: new Knowledge(store, loadConfig()), calls };
  }

  test('a claim is stored verbatim, not paraphrased', async () => {
    // Left to itself the backend runs an LLM over what it is given and keeps
    // what it decides is durable. A paraphrase of an invariant is not the
    // invariant, and nothing could check it afterwards.
    const { knowledge, calls } = fake();
    await knowledge.add([Claim.parse(claim)], Scope.repo('/code/app'));
    const [messages, options] = calls[0]!.args as [MemoryMessage[], { infer: boolean; metadata: unknown }];
    expect(messages[0]!.content).toStartWith(`invariant: ${claim.statement}`);
    expect(options.infer).toBe(false);
    expect(options.metadata).toMatchObject({ nimbus: 'claim', kind: 'invariant' });
  });

  test('every call carries the scope it is about', async () => {
    const { knowledge, calls } = fake();
    const scope = Scope.repo('/code/app');
    await knowledge.add([Claim.parse(claim)], scope);
    await knowledge.list(scope);
    await knowledge.search('how is auth done?', scope);
    await knowledge.clear(scope);
    for (const call of calls) expect(call.scope.runId).toBe(scope.id);
  });

  test('what comes back is only ever claims', async () => {
    const parsed = Claim.parse(claim);
    const { knowledge } = fake([
      { id: 'm1', memory: parsed.text(), metadata: parsed.metadata() },
      { id: 'm2', memory: 'Ricardo prefers short commit messages' },
    ]);
    const listed = await knowledge.list(Scope.repo('/code/app'));
    expect(listed).toHaveLength(1);
    expect(listed[0]!.statement).toBe(claim.statement);
  });
});

describe('taking a claim back', () => {
  const config = loadConfig();
  const here = Scope.repo('/code/app');
  const owner = here.for(config);

  /** A stored claim as `get` returns it: with who it belongs to. */
  function stored(id: string, over: Partial<MemoryRecord> = {}): MemoryRecord {
    const parsed = Claim.parse(claim);
    return {
      id,
      memory: parsed.text(),
      metadata: parsed.metadata(),
      userId: owner.userId,
      agentId: owner.agentId,
      runId: here.id!,
      ...over,
    };
  }

  /** `written` is what the store answers an add with. */
  function store(records: MemoryRecord[], written: MemoryRecord[] = []) {
    const deleted: string[] = [];
    const memory: MemoryStore = {
      backend: 'oss',
      enabled: true,
      async search() {
        return [];
      },
      async add() {
        return written;
      },
      async list() {
        return records;
      },
      async clear() {
        return 0;
      },
      async get(id: string) {
        return records.find((one) => one.id === id);
      },
      async delete(id: string) {
        deleted.push(id);
      },
    };
    return { knowledge: new Knowledge(memory, config), deleted };
  }

  test('removes one claim and leaves the rest of the repository', async () => {
    const { knowledge, deleted } = store([stored('c1'), stored('c2')]);
    const removed = await knowledge.remove(['c1'], here);
    expect(deleted).toEqual(['c1']);
    expect(removed.map((one) => one.id)).toEqual(['c1']);
    expect(removed[0]!.statement).toBe(claim.statement);
  });

  test('what was removed can be written back as it was', async () => {
    // The undo is a pipe: `remove --json` prints claims in the shape `add`
    // reads, and the id and score it carries are not part of that shape.
    const { knowledge } = store([stored('c1')]);
    const [removed] = await knowledge.remove(['c1'], here);
    const again = Claim.parse(JSON.parse(JSON.stringify(removed!.toJSON())));
    expect(again.metadata()).toEqual(removed!.metadata());
  });

  test('an id that is not there removes nothing', async () => {
    const { knowledge, deleted } = store([stored('c1')]);
    await expect(knowledge.remove(['nope'], here)).rejects.toThrow(/Nothing removed: no claim nope/);
    expect(deleted).toEqual([]);
  });

  test('one bad id refuses the lot, so a retraction is never half done', async () => {
    const { knowledge, deleted } = store([stored('c1')]);
    await expect(knowledge.remove(['c1', 'nope'], here)).rejects.toThrow(/no claim nope/);
    expect(deleted).toEqual([]);
  });

  test('a claim about another repository is refused, and says which one it is about', async () => {
    // The delete underneath is by id alone. This is what keeps a remove run
    // in one checkout from reaching into another repository's claims.
    const elsewhere = Scope.repo('/code/other').id!;
    const { knowledge, deleted } = store([stored('c1', { runId: elsewhere })]);
    await expect(knowledge.remove(['c1'], here)).rejects.toThrow(`c1 is a claim about ${elsewhere}, not ${here}`);
    expect(deleted).toEqual([]);
  });

  test('a claim that holds everywhere is not this repository\'s to remove', async () => {
    const { runId: _, ...unscoped } = stored('c1');
    const { knowledge, deleted } = store([unscoped]);
    await expect(knowledge.remove(['c1'], here)).rejects.toThrow(/c1 is a claim about user/);
    expect(deleted).toEqual([]);
  });

  test("another user's or another agent's record is not there at all", async () => {
    const { knowledge, deleted } = store([stored('c1', { userId: 'grace' }), stored('c2', { agentId: 'other' })]);
    await expect(knowledge.remove(['c1'], here)).rejects.toThrow(/no claim c1/);
    await expect(knowledge.remove(['c2'], here)).rejects.toThrow(/no claim c2/);
    expect(deleted).toEqual([]);
  });

  test('a memory the prompt path wrote is not a claim, and is left alone', async () => {
    const { knowledge, deleted } = store([stored('m1', { memory: 'prefers short commits', metadata: {} })]);
    await expect(knowledge.remove(['m1'], here)).rejects.toThrow(/m1 is a memory, not a claim/);
    expect(deleted).toEqual([]);
  });

  test('an id named twice is removed once', async () => {
    const { knowledge, deleted } = store([stored('c1')]);
    await knowledge.remove(['c1', 'c1'], here);
    expect(deleted).toEqual(['c1']);
  });

  test('a claim written comes back with the id the store gave it', async () => {
    // So the writer that got one wrong can take it back without listing the
    // repository to find it.
    const { knowledge } = store([], [{ id: 'new-1', memory: 'x' }]);
    const [added] = await knowledge.add([Claim.parse(claim)], here);
    expect(added!.toJSON()).toMatchObject({ id: 'new-1', kind: 'invariant', statement: claim.statement });
  });

  test('a store that gives no id back still writes the claim', async () => {
    const { knowledge } = store([]);
    const [added] = await knowledge.add([Claim.parse(claim)], here);
    expect(added!.id).toBeUndefined();
    expect(added!.statement).toBe(claim.statement);
  });

  test('the listing shows each claim\'s id, so a person can name the one to remove', () => {
    const read = Claim.fromRecord(stored('c1'))!;
    expect(read.describe()).toContain('id c1');
  });
});
