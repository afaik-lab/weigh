// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { loadConfig, type KnowledgeSettings } from '../src/config.js';
import type { ChangedFile, Hunk } from '../src/diff.js';
import { Claim, Knowledge, Recall } from '../src/knowledge/index.js';
import type { MemoryRecord, MemoryScope, MemoryStore } from '../src/memory/index.js';
import { Scope } from '../src/memory/scope.js';

const REPO = '/code/app';
const BRANCH = 'feat/total';

const LIMITS: KnowledgeSettings = {
  enabled: true,
  threshold: 0.45,
  perFile: 3,
  files: 12,
  repoCap: 10,
  userCap: 5,
  scan: 200,
  budget: 8_000,
  similar: 0.85,
};

function claim(statement: string, extra: Partial<Record<string, unknown>> = {}): Claim {
  return Claim.parse({
    kind: 'convention',
    statement,
    evidence: ['src/a.ts'],
    ...extra,
  });
}

/** A claim as the store hands it back: scored, with an id of its own. */
function record(one: Claim, score?: number, similarity?: number): MemoryRecord {
  return {
    id: one.statement,
    memory: one.text(),
    metadata: one.metadata(),
    ...(score !== undefined && { score }),
    ...(similarity !== undefined && { similarity }),
  };
}

function hunk(text: string): Hunk {
  return { header: '@@ -1 +1 @@', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, addedLines: [1], text };
}

function file(path: string, text = '+const x = 1', extra: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    previousPath: null,
    status: 'modified',
    additions: 1,
    deletions: 0,
    binary: false,
    hunks: [hunk(`@@ -1 +1 @@\n${text}`)],
    ...extra,
  };
}

interface Reads {
  lists: { runId?: string; limit?: number }[];
  searches: { query: string; runId?: string; topK?: number; threshold?: number }[];
}

/**
 * A store that answers from two tables, and records what it was asked.
 *
 * Keyed by the scope's run id — `user` for the one that has none — because the
 * failure this is here to catch is a read that ignores the scope it was handed.
 */
function fake(options: {
  lists?: Record<string, MemoryRecord[]>;
  hits?: (query: string, runId?: string) => MemoryRecord[];
  failSearch?: boolean;
}) {
  const reads: Reads = { lists: [], searches: [] };
  const store: MemoryStore = {
    backend: 'oss',
    enabled: true,
    async search(query, scope: MemoryScope, searchOptions) {
      reads.searches.push({ query, ...(scope.runId && { runId: scope.runId }), ...searchOptions });
      if (options.failSearch) throw new Error('qdrant is not running');
      return options.hits?.(query, scope.runId) ?? [];
    },
    async add() {
      return [];
    },
    async list(scope: MemoryScope, listOptions) {
      reads.lists.push({ ...(scope.runId && { runId: scope.runId }), ...listOptions });
      return options.lists?.[scope.runId ?? 'user'] ?? [];
    },
    async clear() {
      return 0;
    },
    async get() {
      return undefined;
    },
    async delete() {},
    async update() {},
  };
  return { knowledge: new Knowledge(store, loadConfig()), reads };
}

const repoScope = Scope.repo(REPO).id!;
const branchScope = Scope.target(REPO, BRANCH).id!;

function recall(
  options: Parameters<typeof fake>[0],
  limits: Partial<KnowledgeSettings> = {},
  change: { branch?: string | null; files?: ChangedFile[] } = {},
) {
  const { knowledge, reads } = fake(options);
  const warnings: string[] = [];
  const recaller = new Recall(knowledge, { ...LIMITS, ...limits }, (message) => warnings.push(message));
  return {
    reads,
    warnings,
    recalled: recaller.for({
      target: REPO,
      branch: change.branch === undefined ? BRANCH : change.branch,
      files: change.files ?? [file('src/record/store.ts')],
    }),
  };
}

describe('what reaches the review', () => {
  test('a house rule is posted on the wall, not searched for', async () => {
    const rule = claim('TypeScript files do not use semicolons', { applies: ['*'] });
    const { recalled } = recall({ lists: { [repoScope]: [record(rule)] } });
    const rendered = (await recalled).render();
    expect(rendered).toContain('TypeScript files do not use semicolons');
    expect(rendered).toContain('holds everywhere in this repository');
  });

  test('a glob that names a changed file is a guarantee, not a ranking', async () => {
    // Nothing is searched here: the store returns no hits at all, and the
    // claim is in because its glob says it governs the file under review.
    const governed = claim('Stores refuse to overwrite a record', { applies: ['src/record/**'] });
    const { recalled } = recall({ lists: { [repoScope]: [record(governed)] } });
    const rendered = (await recalled).render();
    expect(rendered).toContain('Stores refuse to overwrite a record');
    expect(rendered).toContain('governs src/record/store.ts');
  });

  test('a glob that names nothing in the change stays out', async () => {
    const elsewhere = claim('Controllers validate at the edge', { applies: ['apps/api/**'] });
    const { recalled } = recall({ lists: { [repoScope]: [record(elsewhere)] } });
    expect((await recalled).isEmpty).toBe(true);
  });

  test('proximity is queried from the code, not from the path', async () => {
    // The correction that matters. "TypeScript files do not use semicolons"
    // has almost nothing in common with the string `src/record/store.ts`, and
    // a query built from the path misses every claim worth most.
    const { reads, recalled } = recall(
      { hits: () => [] },
      {},
      { files: [file('src/record/store.ts', '+  await this.volvoAuth.token()')] },
    );
    await recalled;
    const query = reads.searches[0]!.query;
    expect(query).toContain('await this.volvoAuth.token()');
    // Markers and headers come off: a leading `+` makes two copies of one line
    // of code look like two different strings.
    expect(query).not.toContain('@@');
    expect(query).not.toContain('+  await');
    expect(query.split('\n')[0]).toBe('src/record/store.ts');
  });

  test('one query per changed file, each capped', async () => {
    const { reads, recalled } = recall(
      { hits: () => [] },
      { perFile: 2 },
      { files: [file('src/a.ts'), file('src/b.ts')] },
    );
    await recalled;
    expect(reads.searches).toHaveLength(2);
    expect(reads.searches.map((s) => s.topK)).toEqual([2, 2]);
  });

  test('the most-changed files are the ones queried', async () => {
    const { reads, recalled } = recall(
      { hits: () => [] },
      { files: 1 },
      {
        files: [
          file('src/small.ts', '+a', { additions: 1 }),
          file('src/large.ts', '+b', { additions: 90, deletions: 20 }),
        ],
      },
    );
    await recalled;
    expect(reads.searches).toHaveLength(1);
    expect(reads.searches[0]!.query).toStartWith('src/large.ts');
  });

  test('a rewritten README does not take the slot of the code', async () => {
    const { reads, recalled } = recall(
      { hits: () => [] },
      { files: 1 },
      {
        files: [
          file('README.md', '+ pages of prose', { additions: 300, deletions: 120 }),
          file('src/service.ts', '+  await auth.sign(request);', { additions: 4, deletions: 2 }),
        ],
      },
    );
    await recalled;
    expect(reads.searches.map((s) => s.query.split('\n')[0])).toEqual(['src/service.ts']);
  });

  test('prose is still queried when there is room for it', async () => {
    const { reads, recalled } = recall(
      { hits: () => [] },
      { files: 3 },
      {
        files: [
          file('docs/guide.md', '+ how the records work', { additions: 80 }),
          file('src/service.ts', '+  await auth.sign(request);', { additions: 4 }),
        ],
      },
    );
    await recalled;
    // Ordered behind the code, not dropped: a claim can be about the docs.
    expect(reads.searches.map((s) => s.query.split('\n')[0])).toEqual(['src/service.ts', 'docs/guide.md']);
  });

  test('a lockfile and a binary are not embedded', async () => {
    const { reads, recalled } = recall(
      { hits: () => [] },
      {},
      {
        files: [
          file('bun.lock', '+ lots of hashes'),
          file('logo.png', '', { binary: true, hunks: [] }),
          file('src/a.ts'),
        ],
      },
    );
    await recalled;
    expect(reads.searches.map((s) => s.query.split('\n')[0])).toEqual(['src/a.ts']);
  });

  test('one claim found by four files takes one place, not four', async () => {
    const shared = record(claim('All API calls go through AuthService'), 0.7);
    const single = record(claim('Migrations are never edited'), 0.6);
    const { recalled } = recall(
      { hits: (query) => (query.startsWith('src/b.ts') ? [shared, single] : [shared]) },
      { repoCap: 2 },
      { files: [file('src/a.ts'), file('src/b.ts')] },
    );
    const rendered = (await recalled).render();
    // Deduped before the cap. Deduped after it, the second claim would have
    // lost its place to a repeat of the first.
    expect(rendered).toContain('All API calls go through AuthService');
    expect(rendered).toContain('Migrations are never edited');
  });

  test('a claim already in by glob is not listed again as a near miss', async () => {
    const governed = claim('Stores refuse to overwrite a record', { applies: ['src/record/**'] });
    const { recalled } = recall({
      lists: { [repoScope]: [record(governed)] },
      hits: () => [record(governed, 0.9)],
    });
    const rendered = (await recalled).render();
    expect(rendered.match(/Stores refuse to overwrite a record/g)).toHaveLength(1);
    expect(rendered).toContain('governs src/record/store.ts');
  });

  test('a hit below the floor is noise with a score on it', async () => {
    // Measured: an unrelated glossary claim came back at 0.406 against a hunk
    // it had nothing to do with. The floor is applied here as well as asked of
    // the backend, because one of the two backends is a hosted API.
    const { recalled } = recall({ hits: () => [record(claim('Nouns are singular'), 0.406)] }, { threshold: 0.45 });
    expect((await recalled).isEmpty).toBe(true);
  });

  test('the floor is held to the similarity, not to a blended score', async () => {
    // mem0 adds keyword and entity matches into its score and scales it by
    // what else the search found. It filters its own threshold on the
    // similarity, so a hit it let through must not be dropped here on the
    // blended number.
    const near = claim('Stores refuse to overwrite a record');
    const kept = recall({ hits: () => [record(near, 0.3, 0.6)] }, { threshold: 0.45 });
    expect((await kept.recalled).size).toBe(1);

    const far = claim('Nouns are singular');
    const dropped = recall({ hits: () => [record(far, 0.9, 0.3)] }, { threshold: 0.45 });
    expect((await dropped.recalled).isEmpty).toBe(true);
  });

  test('hits are ranked across files by the similarity, not by a blended score', async () => {
    // A blended score is scaled per search, so two files' scores do not
    // compare. The similarity does, and it is what picks the places.
    const blendedHigh = claim('Nouns are singular');
    const closer = claim('Stores refuse to overwrite a record');
    const { recalled } = recall(
      {
        hits: (query) =>
          query.startsWith('src/a.ts') ? [record(blendedHigh, 0.95, 0.5)] : [record(closer, 0.6, 0.8)],
      },
      { repoCap: 1 },
      { files: [file('src/a.ts'), file('src/b.ts')] },
    );
    const rendered = (await recalled).render();
    expect(rendered).toContain('Stores refuse to overwrite a record');
    expect(rendered).not.toContain('Nouns are singular');
  });

  test('the calibration view prints the similarity the floor reads', async () => {
    // `weigh context recall` is what the threshold is tuned against, so it
    // has to show the number the threshold is compared with.
    const near = claim('Stores refuse to overwrite a record');
    const { recalled } = recall({ hits: () => [record(near, 0.3, 0.6)] });
    expect((await recalled).explain()).toContain('[proximity] · similarity 0.600 · score 0.300');
  });

  test('a hit the backend did not score is kept', async () => {
    const { recalled } = recall({ hits: () => [record(claim('Nouns are singular'))] });
    expect((await recalled).size).toBe(1);
  });
});

describe('the three scopes', () => {
  test('each scope is read with its own id, and nothing wider', async () => {
    // The 3.3 failure, kept nailed down: every read here carries the scope it
    // is about, and a repository's claims are never answered from another's.
    const { reads, recalled } = recall({ hits: () => [] });
    await recalled;
    expect(reads.lists.map((l) => l.runId)).toEqual([repoScope, branchScope, undefined]);
    expect(reads.searches.every((s) => s.runId === repoScope)).toBe(true);
  });

  test('the thread on this change is listed in full, and never searched', async () => {
    // A correction must never be the eleventh most relevant and therefore
    // absent. Twelve of them, against a repository cap of ten.
    const thread = Array.from({ length: 12 }, (_, i) => record(claim(`#${i + 1} is intentional`)));
    const { reads, recalled } = recall({ lists: { [branchScope]: thread } }, { repoCap: 10 });
    const result = await recalled;
    expect(result.blocks.find((b) => b.label === 'This change')!.size).toBe(12);
    expect(reads.lists.find((l) => l.runId === branchScope)!.limit).toBeUndefined();
  });

  test('a detached head has no thread to read', async () => {
    const { reads, recalled } = recall({ hits: () => [] }, {}, { branch: null });
    await recalled;
    expect(reads.lists.map((l) => l.runId)).toEqual([repoScope, undefined]);
  });

  test('user scope is small, capped, and always in', async () => {
    const mine = Array.from({ length: 4 }, (_, i) => record(claim(`Preference ${i}`)));
    const { reads, recalled } = recall({ lists: { user: mine } }, { userCap: 2, scan: 50 });
    const result = await recalled;
    // Read wide, capped here: the cap is on what reaches the prompt, and the
    // filter below needs more than the cap to filter.
    expect(reads.lists.find((l) => l.runId === undefined)!.limit).toBe(50);
    expect(result.blocks.find((b) => b.label === 'How you review')!.size).toBe(2);
  });

  test("another repository's claims are not read as how you review", async () => {
    // A read at user scope filters on the user and nothing narrower, so it
    // answers with every repository's claims too. Printing those under "how
    // you review" would put another project's conventions in front of this
    // review as though they were yours.
    const foreign = { ...record(claim('Controllers are thin')), runId: 'repo:other-1234' };
    const mine = record(claim('Nits are not worth a comment'));
    const result = await recall({ lists: { user: [foreign, mine] } }).recalled;
    const block = result.blocks.find((b) => b.label === 'How you review')!;
    expect(block.size).toBe(1);
    expect(result.render()).not.toContain('Controllers are thin');
  });

  test('the blocks are never interleaved', async () => {
    const rendered = (
      await recall({
        lists: {
          [repoScope]: [record(claim('Semicolons are not used', { applies: ['*'] }))],
          [branchScope]: [record(claim('#3 is intentional'))],
          user: [record(claim('Nits are not worth a comment'))],
        },
      }).recalled
    ).render();
    expect(rendered.indexOf('## This repository')).toBeLessThan(rendered.indexOf('## This change'));
    expect(rendered.indexOf('## This change')).toBeLessThan(rendered.indexOf('## How you review'));
  });
});

describe('the budget', () => {
  test('what does not fit is named, not dropped quietly', async () => {
    const rules = Array.from({ length: 4 }, (_, i) =>
      record(claim(`House rule number ${i + 1}`, { applies: ['*'] })),
    );
    const result = await recall({ lists: { [repoScope]: rules } }, { budget: 220 }).recalled;
    const rendered = result.render();
    expect(result.size).toBe(4);
    expect(result.dropped).toBeGreaterThan(0);
    expect(rendered).toContain('did not fit the context');
    expect(result.describe()).toContain('over budget');
  });

  test('the thread on this change is filled before anything else', async () => {
    // Priority, not reading order. A correction that fell off the end of a
    // budget would be a defect silenced by accident.
    const result = await recall(
      {
        lists: {
          [repoScope]: [record(claim('House rule', { applies: ['*'] }))],
          [branchScope]: [record(claim('#3 is intentional'))],
        },
      },
      { budget: 120 },
    ).recalled;
    const rendered = result.render();
    expect(rendered).toContain('#3 is intentional');
    expect(rendered).not.toContain('- convention: House rule');
  });

  test('a thread longer than the budget is never cut', async () => {
    // Filling the thread first is not enough. A correction past the end of the
    // budget is as silent as one that never had room.
    const thread = Array.from({ length: 4 }, (_, i) => record(claim(`#${i + 1} is intentional`)));
    const result = await recall({ lists: { [branchScope]: thread } }, { budget: 120 }).recalled;
    const rendered = result.render();
    for (let i = 1; i <= 4; i++) expect(rendered).toContain(`#${i} is intentional`);
    expect(result.dropped).toBe(0);
  });

  test('the other blocks share what the thread leaves', async () => {
    const lists = {
      [branchScope]: Array.from({ length: 3 }, (_, i) => record(claim(`#${i + 1} is intentional`))),
      [repoScope]: Array.from({ length: 3 }, (_, i) => record(claim(`House rule ${i + 1}`, { applies: ['*'] }))),
    };
    // Measure the claims first, so the budget below is exact: the thread
    // whole, one house rule, and a few characters short of a second.
    const measured = await recall({ lists }).recalled;
    const cost = (label: string) =>
      measured.blocks
        .find((block) => block.label === label)!
        .found.map((entry) => entry.describe().join('\n').length + 1);
    const thread = cost('This change').reduce((a, b) => a + b, 0);
    const [first] = cost('This repository');

    const result = await recall({ lists }, { budget: thread + first! + 10 }).recalled;
    const repo = result.blocks.find((block) => block.label === 'This repository')!;
    expect(repo.kept).toHaveLength(1);
    expect(repo.dropped).toBe(2);
    expect(result.dropped).toBe(2);
  });

  test('a thread over the whole budget leaves the others named, not shown', async () => {
    const result = await recall(
      {
        lists: {
          [branchScope]: Array.from({ length: 4 }, (_, i) => record(claim(`#${i + 1} is intentional`))),
          [repoScope]: [record(claim('House rule', { applies: ['*'] }))],
        },
      },
      { budget: 120 },
    ).recalled;
    const rendered = result.render();
    expect(rendered).toContain('#4 is intentional');
    expect(rendered).not.toContain('- convention: House rule');
    expect(rendered).toContain('1 further claim in this block did not fit the context.');
    expect(result.dropped).toBe(1);
  });

  test('nothing recalled renders nothing at all', async () => {
    const result = await recall({ hits: () => [] }).recalled;
    expect(result.isEmpty).toBe(true);
    expect(result.render()).toBe('');
  });
});

describe('when the store is not there', () => {
  test('a failed search costs the review its context, not its run', async () => {
    const rule = claim('Semicolons are not used', { applies: ['*'] });
    const { warnings, recalled } = recall({ lists: { [repoScope]: [record(rule)] }, failSearch: true });
    const result = await recalled;
    expect(result.render()).toContain('Semicolons are not used');
    expect(warnings.join(' ')).toContain('could not recall');
  });

  test('a full scan says so, because the glob mechanisms are guarantees', async () => {
    const many = Array.from({ length: 3 }, (_, i) => record(claim(`Claim ${i}`)));
    const { warnings, recalled } = recall({ lists: { [repoScope]: many } }, { scan: 3 });
    await recalled;
    expect(warnings.join(' ')).toContain('there may be more');
  });
});

describe('what the model is told about them', () => {
  test('a claim is context, and never the evidence a finding rests on', async () => {
    const result = await recall({ lists: { [repoScope]: [record(claim('X', { applies: ['*'] }))] } }).recalled;
    const instructions = result.instructions();
    expect(instructions).toContain('Never cite a claim as the evidence for a finding');
    expect(instructions).toContain('the code is right');
  });

  test('each claim arrives with where it can be checked', async () => {
    const result = await recall({
      lists: { [repoScope]: [record(claim('Auth is centralised', { applies: ['*'], evidence: ['src/auth.ts:1-40'] }))] },
    }).recalled;
    expect(result.render()).toContain('checkable at src/auth.ts:1-40');
  });
});
