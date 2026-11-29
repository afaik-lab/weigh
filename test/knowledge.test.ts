// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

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
    expect(resolved.agentId).toBe('weigh');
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

  test('cites its files without their line ranges', () => {
    const parsed = Claim.parse({ ...claim, evidence: ['src/a.ts:1-40', 'src/a.ts:50', 'src/b.ts'] });
    expect(parsed.cites).toEqual(['src/a.ts', 'src/b.ts']);
  });

  test('a verified claim keeps when it was written, and moves when it last held', () => {
    const written = Claim.parse(claim, new Date('2026-10-01T00:00:00.000Z'), 'aaa111');
    const verified = written.verifiedAt('bbb222', new Date('2026-11-01T00:00:00.000Z'));
    expect(verified.commit).toBe('aaa111');
    expect(verified.at).toBe('2026-10-01T00:00:00.000Z');
    expect(verified.knownAt).toBe('bbb222');
    expect(written.knownAt).toBe('aaa111');
    // And it survives the store: what is written is what is read back.
    const back = Claim.fromRecord({ id: 'c1', memory: verified.text(), metadata: verified.metadata() })!;
    expect(back.verified).toEqual({ commit: 'bbb222', at: '2026-11-01T00:00:00.000Z' });
    expect(back.toJSON()).toMatchObject({ verified: { commit: 'bbb222' } });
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

  test('a claim marked before the rename to Weigh still reads back', () => {
    const { weigh, ...rest } = Claim.parse(claim).metadata();
    const read = Claim.fromRecord({ id: 'm1', memory: 'x', metadata: { ...rest, nimbus: 'claim' } })!;
    expect(read.statement).toBe(claim.statement);
    expect(read.metadata()).toMatchObject({ weigh: 'claim' });
    expect(read.metadata()).not.toHaveProperty('nimbus');
    // Only the old claim marker is carried over. A `nimbus` key with any other
    // value was not a claim, and renaming it blindly would read it as one.
    expect(Claim.fromRecord({ id: 'm2', memory: 'x', metadata: { ...rest, nimbus: 'other' } })).toBeUndefined();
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

describe('which part of the repository a claim is about', () => {
  const about = (evidence: string[], applies?: string[]) =>
    Claim.parse({ ...claim, evidence, ...(applies && { applies }) });

  test('a claim citing a file under the path is about it', () => {
    expect(about(['src/knowledge/store.ts:1-10']).touches('src/knowledge')).toBe(true);
    expect(about(['src/knowledge/store.ts']).touches('./src/knowledge/')).toBe(true);
    expect(about(['src/knowledge/store.ts']).touches('src/knowledge///')).toBe(true);
    expect(about(['src/knowledge/store.ts']).touches('src/knowledge/store.ts')).toBe(true);
  });

  test('a path is a directory, not a string prefix', () => {
    expect(about(['src/knowledgebase/a.ts']).touches('src/knowledge')).toBe(false);
  });

  test('a glob is about a path when it could match a file there', () => {
    expect(about(['README.md'], ['src/**']).touches('src/knowledge')).toBe(true);
    expect(about(['README.md'], ['src/knowledge/**/*.ts']).touches('src')).toBe(true);
    expect(about(['README.md'], ['apps/api/**']).touches('src/knowledge')).toBe(false);
  });

  test('a house rule is about every part', () => {
    expect(about(['README.md'], ['*']).touches('src/knowledge')).toBe(true);
  });

  test('a claim about somewhere else is not', () => {
    expect(about(['apps/web/page.tsx']).touches('src/knowledge')).toBe(false);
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
      async update() {},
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
    expect(options.metadata).toMatchObject({ weigh: 'claim', kind: 'invariant' });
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

  /**
   * `written` is what the store answers an add with. A write to an id in
   * `failing` rejects; every write waits a moment, so `peak` counts how many
   * were in flight together.
   */
  function store(records: MemoryRecord[], written: MemoryRecord[] = [], failing: string[] = []) {
    const deleted: string[] = [];
    const updated: { id: string; metadata: Record<string, unknown> }[] = [];
    const inFlight = { now: 0, peak: 0 };
    const write = async (id: string, done: () => void) => {
      inFlight.peak = Math.max(inFlight.peak, ++inFlight.now);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight.now--;
      if (failing.includes(id)) throw new Error('store went away');
      done();
    };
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
        await write(id, () => deleted.push(id));
      },
      async update(id: string, metadata: Record<string, unknown>) {
        await write(id, () => updated.push({ id, metadata }));
      },
    };
    return { knowledge: new Knowledge(memory, config), deleted, updated, inFlight };
  }

  const many = (n: number) => Array.from({ length: n }, (_, i) => `c${i + 1}`);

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

  test('confirming stamps the commit it held at, and keeps everything else', async () => {
    const { knowledge, updated, deleted } = store([stored('c1')]);
    const [confirmed] = await knowledge.confirm(['c1'], here, { commit: 'abc123', now: new Date('2026-11-05T00:00:00.000Z') });
    expect(deleted).toEqual([]);
    expect(updated).toHaveLength(1);
    expect(updated[0]!.id).toBe('c1');
    expect(updated[0]!.metadata).toMatchObject({
      weigh: 'claim',
      statement: claim.statement,
      verified: { commit: 'abc123', at: '2026-11-05T00:00:00.000Z' },
    });
    expect(confirmed!.id).toBe('c1');
  });

  test('confirming is checked like removing: one bad id touches nothing', async () => {
    const elsewhere = Scope.repo('/code/other').id!;
    const { knowledge, updated } = store([stored('c1'), stored('c2', { runId: elsewhere })]);
    await expect(knowledge.confirm(['c1', 'c2'], here, { commit: 'abc123' })).rejects.toThrow(/Nothing confirmed: c2 is a claim about/);
    expect(updated).toEqual([]);
  });

  test("a caller's own reason refuses one, and so the lot", async () => {
    const { knowledge, updated } = store([stored('c1'), stored('c2')]);
    const check = (claim: Claim) => (claim.id === 'c2' ? 'cites files with uncommitted changes (a.ts)' : undefined);
    await expect(knowledge.confirm(['c1', 'c2'], here, { commit: 'abc123', check })).rejects.toThrow(
      'Nothing confirmed: c2 cites files with uncommitted changes (a.ts).',
    );
    expect(updated).toEqual([]);
  });

  test('an id named twice is removed once', async () => {
    const { knowledge, deleted } = store([stored('c1')]);
    await knowledge.remove(['c1', 'c1'], here);
    expect(deleted).toEqual(['c1']);
  });

  test('a failed delete does not stop the others, and the error names what went and what did not', async () => {
    // A retry of the whole list would be refused once some ids are gone, so
    // the message has to say which ones to retry.
    const { knowledge, deleted } = store([stored('c1'), stored('c2'), stored('c3')], [], ['c2']);
    await expect(knowledge.remove(['c1', 'c2', 'c3'], here)).rejects.toThrow(
      'Removed 2 of 3 claims (c1, c3). Not removed: c2 (store went away).',
    );
    expect(deleted.sort()).toEqual(['c1', 'c3']);
  });

  test('a failed confirm names the claims it did stamp', async () => {
    const { knowledge, updated } = store([stored('c1'), stored('c2')], [], ['c1', 'c2']);
    await expect(knowledge.confirm(['c1', 'c2'], here, { commit: 'abc123' })).rejects.toThrow(
      'Confirmed 0 of 2 claims. Not confirmed: c1 (store went away); c2 (store went away).',
    );
    expect(updated).toEqual([]);
  });

  test('writes run side by side, but never more than eight at once', async () => {
    const ids = many(20);
    const { knowledge, deleted, inFlight } = store(ids.map((id) => stored(id)));
    const removed = await knowledge.remove(ids, here);
    expect(deleted.sort()).toEqual([...ids].sort());
    expect(removed.map((one) => one.id)).toEqual(ids);
    expect(inFlight.peak).toBe(8);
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
