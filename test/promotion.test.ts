// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { loadConfig } from '../src/config.js';
import { Correction, Promotion, type CorrectionLabel } from '../src/corrections/index.js';
import { Finding, StaticFiles, type ReportedFinding } from '../src/findings.js';
import { Knowledge } from '../src/knowledge/index.js';
import type { AddOptions, MemoryMessage, MemoryRecord, MemoryScope, MemoryStore } from '../src/memory/index.js';
import { Scope } from '../src/memory/scope.js';

const PATH = 'src/cart.ts';
const FILE = ['export function total(items: Item[]): number {', '  let sum = 0;', '  return sum + 1;', '}'].join('\n');
const REPO = '/code/app';

function reported(over: Partial<ReportedFinding> = {}): ReportedFinding {
  return {
    severity: 'high',
    category: 'correctness',
    title: 'Missing null guard on item.price',
    body: 'A null price reaches the multiplication and the total becomes NaN.',
    path: PATH,
    line: 3,
    evidence: [{ path: PATH, line: 3, snippet: '  return sum + 1;' }],
    confidence: 0.8,
    suggestion: null,
    ...over,
  };
}

const finding = (over: Partial<ReportedFinding> = {}) => Finding.from(reported(over), new StaticFiles({ [PATH]: FILE }));

function ruling(
  label: CorrectionLabel,
  over: { reason?: string; citations?: string[]; at?: string } = {},
): Correction {
  return Correction.of({
    label,
    finding: finding(),
    reason: over.reason ?? 'prices are validated at the edge',
    citations: over.citations ?? [],
    review: '2026-10-28T09-00-00-000Z-aaaa',
    target: REPO,
    branch: 'feat/total',
    by: 'ada',
    at: over.at ?? '2026-10-28T09:05:00.000Z',
  });
}

/** A store that records what it was asked to write. */
function fake(
  options: { enabled?: boolean; reason?: string; failOn?: string; lists?: MemoryRecord[]; finds?: MemoryRecord[] } = {},
  onWarn?: (message: string) => void,
) {
  const writes: { text: string; scope: MemoryScope; options: AddOptions | undefined }[] = [];
  const store: MemoryStore = {
    backend: 'oss',
    enabled: options.enabled ?? true,
    ...(options.reason !== undefined && { reason: options.reason }),
    async search() {
      return options.finds ?? [];
    },
    async add(messages: MemoryMessage[], scope: MemoryScope, addOptions?: AddOptions) {
      const text = messages.map((one) => one.content).join('\n');
      if (options.failOn && text.includes(options.failOn)) throw new Error('qdrant is not running');
      writes.push({ text, scope, options: addOptions });
      return [];
    },
    async list() {
      return options.lists ?? [];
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
  return { promotion: new Promotion(new Knowledge(store, loadConfig()), onWarn), writes };
}

describe('what a ruling teaches', () => {
  test('an intentional becomes a convention that holds everywhere', () => {
    const claim = Promotion.claimFor(ruling('intentional'))!;
    expect(claim.kind).toBe('convention');
    // The reason, exactly as it was typed. A model asked to phrase it better
    // would be paraphrasing an invariant, and the person who wrote it has to
    // recognise it when a later review quotes it back.
    expect(claim.statement).toBe('prices are validated at the edge');
    expect(claim.isHouseRule).toBe(true);
    // A convention the reviewer is only told about when it touches one file is
    // one it will break in the next file.
    expect(claim.appliesTo('src/elsewhere/other.ts')).toBe(true);
  });

  test('an incorrect becomes an invariant about the code it cited', () => {
    const claim = Promotion.claimFor(ruling('incorrect', { citations: ['src/dto.ts:12'] }))!;
    expect(claim.kind).toBe('invariant');
    expect(claim.isHouseRule).toBe(false);
    expect(claim.evidence).toEqual([`${PATH}:3`, 'src/dto.ts:12']);
    expect(claim.applies).toEqual([PATH, 'src/dto.ts']);
    expect(claim.appliesTo(PATH)).toBe(true);
    expect(claim.appliesTo('src/dto.ts')).toBe(true);
    // Not everywhere: a fact about particular code reaches the reviews that
    // touch it, by glob, and everything else by meaning.
    expect(claim.appliesTo('src/unrelated.ts')).toBe(false);
  });

  test('the finding is evidence even when nothing was cited', () => {
    // `intentional` needs a reason and not a citation, because the code being
    // called deliberate is the code the finding already named.
    expect(Promotion.claimFor(ruling('intentional'))!.evidence).toEqual([`${PATH}:3`]);
  });

  test('the three that concede the defect teach nothing', () => {
    for (const label of ['wont-fix', 'out-of-scope', 'confirmed'] as const) {
      expect(Promotion.claimFor(ruling(label))).toBeUndefined();
    }
  });

  test('a ruling with no reason teaches nothing', () => {
    const bare = Correction.of({
      label: 'intentional',
      finding: finding(),
      citations: [],
      review: 'r',
      target: REPO,
      branch: null,
      by: 'ada',
    });
    expect(Promotion.claimFor(bare)).toBeUndefined();
  });

  test('the claim says a human wrote it, and when', () => {
    const claim = Promotion.claimFor(ruling('intentional'), { commit: 'abc1234' })!;
    expect(claim.source).toBe('correction');
    // The ruling's own time, not the promotion's: a claim promoted late is as
    // old as the sentence in it.
    expect(claim.at).toBe('2026-10-28T09:05:00.000Z');
    expect(claim.commit).toBe('abc1234');
    expect(claim.confidence).toBe(0.9);
  });
});

describe('writing what a ruling teaches', () => {
  test('one claim per teaching ruling, in repository scope, never inferred', async () => {
    const { promotion, writes } = fake();
    const written = await promotion.of(
      [ruling('intentional'), ruling('wont-fix'), ruling('incorrect', { reason: 'qty is an integer', citations: ['src/dto.ts'] })],
      REPO,
    );

    expect(writes.length).toBe(2);
    expect(written.length).toBe(2);
    expect(writes.every((one) => one.scope.runId === Scope.repo(REPO).id)).toBe(true);
    // The whole point of going through `Knowledge`: left to itself the backend
    // runs a model over what it is given and keeps its own paraphrase.
    expect(writes.every((one) => one.options?.infer === false)).toBe(true);
    expect(writes[0]!.options?.metadata).toMatchObject({ nimbus: 'claim', kind: 'convention', source: 'correction' });
  });

  test('a store that is off costs the loop its compounding and nothing else', async () => {
    const warnings: string[] = [];
    const store: MemoryStore = {
      backend: 'disabled',
      enabled: false,
      reason: 'MEM0_API_KEY is not set',
      async search() {
        return [];
      },
      async add() {
        throw new Error('nothing may be written');
      },
      async list() {
        return [];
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
    const promotion = new Promotion(new Knowledge(store, loadConfig()), (message) => warnings.push(message));

    expect(await promotion.of([ruling('intentional')], REPO)).toEqual([]);
    expect(promotion.enabled).toBe(false);
    expect(warnings[0]).toContain('MEM0_API_KEY is not set');
    // Says where the rulings still are, and what to run when a backend exists.
    expect(warnings[0]).toContain('nimbus corrections promote');
  });

  test('two rulings in one batch with the same reason are written once', async () => {
    // `pending` cannot catch these: neither copy is in the store when it looks.
    const { promotion, writes } = fake();
    const written = await promotion.of([ruling('intentional'), ruling('intentional')], REPO);
    expect(writes.length).toBe(1);
    expect(written.length).toBe(1);
  });

  test('the same reason for findings in two files holds in both', () => {
    // Kept only from the first, the claim would never be recalled for the second file.
    const elsewhere = Correction.of({
      label: 'incorrect',
      finding: finding({ path: 'src/order.ts', evidence: [{ path: 'src/order.ts', line: 3, snippet: '  return sum + 1;' }] }),
      reason: 'qty is an integer',
      citations: [],
      review: '2026-10-28T09-00-00-000Z-aaaa',
      target: REPO,
      branch: 'feat/total',
      by: 'ada',
      at: '2026-10-27T09:05:00.000Z',
    });
    const claims = Promotion.claimsFor([ruling('incorrect', { reason: 'qty is an integer' }), elsewhere]);
    expect(claims.length).toBe(1);
    expect([...claims[0]!.applies].sort()).toEqual(['src/cart.ts', 'src/order.ts']);
    expect([...claims[0]!.evidence].sort()).toEqual(['src/cart.ts:3', 'src/order.ts:3']);
    // As old as the first time someone said it.
    expect(claims[0]!.at).toBe('2026-10-27T09:05:00.000Z');
  });

  test('different reasons stay different claims', () => {
    const claims = Promotion.claimsFor([ruling('intentional'), ruling('intentional', { reason: 'totals are cached' })]);
    expect(claims.map((claim) => claim.statement)).toEqual(['prices are validated at the edge', 'totals are cached']);
  });

  test('nothing to teach asks the store nothing at all', async () => {
    const { promotion, writes } = fake();
    expect(await promotion.of([ruling('wont-fix'), ruling('confirmed')], REPO)).toEqual([]);
    expect(writes.length).toBe(0);
  });

  test('a backend that fails on one claim keeps the others', async () => {
    // One write per claim, so the first of two still lands when the second
    // throws — and what came back is what is actually in the store.
    const warnings: string[] = [];
    const { promotion, writes } = fake({ failOn: 'qty is an integer' }, (message) => warnings.push(message));
    const written = await promotion.of(
      [ruling('intentional'), ruling('incorrect', { reason: 'qty is an integer', citations: ['src/dto.ts'] })],
      REPO,
    );
    expect(writes.map((one) => one.text)).toEqual(['convention: prices are validated at the edge\nsrc/cart.ts']);
    expect(written.map((one) => one.statement)).toEqual(['prices are validated at the edge']);
    expect(warnings[0]).toContain('qdrant is not running');
  });
});

describe('promoting a ledger that was never taught', () => {
  const taught = (statement: string, source = 'correction'): MemoryRecord =>
    ({
      id: statement,
      memory: `convention: ${statement}`,
      metadata: {
        nimbus: 'claim',
        kind: 'convention',
        statement,
        evidence: [`${PATH}:3`],
        confidence: 0.9,
        source,
        at: '2026-10-28T09:05:00.000Z',
      },
    }) as unknown as MemoryRecord;

  test('a ruling the store has already learned is not written twice', async () => {
    const { promotion } = fake({ finds: [taught('prices are validated at the edge')] });
    expect(await promotion.pending([ruling('intentional')], REPO)).toEqual([]);
  });

  test('a ruling nothing has learned is pending', async () => {
    const { promotion } = fake({ finds: [taught('something else entirely')] });
    const pending = await promotion.pending([ruling('intentional'), ruling('wont-fix')], REPO);
    expect(pending.length).toBe(1);
    expect(pending[0]!.label).toBe('intentional');
  });

  test('a claim with the same words from another source does not count as taught', async () => {
    // A priming agent writing the same sentence is not the human's ruling, and
    // a claim nobody signed is not a record that the ruling was acted on.
    const { promotion } = fake({ finds: [taught('prices are validated at the edge', 'priming')] });
    expect((await promotion.pending([ruling('intentional')], REPO)).length).toBe(1);
  });

  test('a claim past any listing cap still counts as taught', async () => {
    // The listing shows nothing (as it would past `knowledge.scan`), but the
    // claim is in the store and a search by its words finds it.
    const { promotion } = fake({ lists: [], finds: [taught('prices are validated at the edge')] });
    expect(await promotion.pending([ruling('intentional')], REPO)).toEqual([]);
  });
});
