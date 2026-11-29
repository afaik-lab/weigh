// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { loadConfig } from '../src/config.js';
import { Claim, Knowledge, Novelty } from '../src/knowledge/index.js';
import type { MemoryRecord, MemoryStore } from '../src/memory/index.js';
import { Scope } from '../src/memory/scope.js';

const here = Scope.repo('/code/app');

function claim(statement: string, kind = 'convention'): Claim {
  return Claim.parse({ kind, statement, evidence: ['src/a.ts'] });
}

function record(id: string, statement: string, score?: number, similarity?: number): MemoryRecord {
  const parsed = claim(statement);
  return {
    id,
    memory: parsed.text(),
    metadata: parsed.metadata(),
    ...(score !== undefined && { score }),
    ...(similarity !== undefined && { similarity }),
  };
}

/**
 * A store holding `held`. A search answers with whatever `near` gives for the
 * query, filtered by the threshold unless `ignoresThreshold`.
 */
function store(
  held: MemoryRecord[],
  near: (query: string) => MemoryRecord[] = () => [],
  ignoresThreshold = false,
) {
  const queries: string[] = [];
  const memory: MemoryStore = {
    backend: 'oss',
    enabled: true,
    async search(query, _scope, options) {
      queries.push(query);
      // As mem0 does: the threshold filters on similarity, not on the score.
      const floor = ignoresThreshold ? 0 : (options?.threshold ?? 0);
      return near(query).filter((one) => (one.similarity ?? one.score ?? 0) >= floor);
    },
    async add() {
      return [];
    },
    async list() {
      return held;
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
  return { knowledge: new Knowledge(memory, loadConfig()), queries };
}

describe('writing only what the repository does not hold', () => {
  test('a sentence already held is skipped, and names the claim that holds it', async () => {
    const { knowledge } = store([record('c1', 'DTOs are validated at the edge')]);
    const { fresh, skipped } = await new Novelty(knowledge, 0.85).sift(
      [claim('DTOs are validated at the edge'), claim('Errors are thrown, not returned')],
      here,
    );
    expect(fresh.map((one) => one.statement)).toEqual(['Errors are thrown, not returned']);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toBe('held');
    expect(skipped[0]!.match.id).toBe('c1');
  });

  test('case, spacing and a closing full stop do not make a sentence new', async () => {
    const { knowledge } = store([record('c1', 'DTOs are validated at the edge')]);
    const { fresh, skipped } = await new Novelty(knowledge, 0.85).sift(
      [claim('dtos are  validated at the Edge.')],
      here,
    );
    expect(fresh).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('held');
  });

  test('a run of closing stops folds away like one', async () => {
    const { knowledge } = store([record('c1', 'DTOs are validated at the edge')]);
    const { fresh } = await new Novelty(knowledge, 0.85).sift([claim('DTOs are validated at the edge.;.')], here);
    expect(fresh).toHaveLength(0);
  });

  test('the same sentence filed under another kind is still the same fact', async () => {
    const { knowledge } = store([record('c1', 'DTOs are validated at the edge')]);
    const { skipped } = await new Novelty(knowledge, 0.85).sift([claim('DTOs are validated at the edge', 'invariant')], here);
    expect(skipped[0]!.reason).toBe('held');
  });

  test('a sentence twice in one batch is written once', async () => {
    // Neither copy is in the store when it looks, so only the batch can tell.
    const { knowledge } = store([]);
    const { fresh, skipped } = await new Novelty(knowledge, 0.85).sift(
      [claim('Errors are thrown, not returned'), claim('Errors are thrown, not returned.')],
      here,
    );
    expect(fresh).toHaveLength(1);
    expect(skipped[0]!.reason).toBe('repeated');
    expect(skipped[0]!.match).toBe(fresh[0]!);
  });

  test('the same fact in other words is held back with its match and score, not written', async () => {
    const { knowledge } = store([], (query) =>
      query.startsWith('Each file holds one class') ? [record('c4', 'One class per file, named after the class', 0.915)] : [],
    );
    const { fresh, skipped } = await new Novelty(knowledge, 0.85).sift(
      [claim('Each file holds one class, named after it'), claim('Errors are thrown, not returned')],
      here,
    );
    expect(fresh.map((one) => one.statement)).toEqual(['Errors are thrown, not returned']);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toBe('similar');
    expect(skipped[0]!.match.id).toBe('c4');
    expect(skipped[0]!.match.score).toBe(0.915);
  });

  test('a neighbour below the floor does not hold a claim back', async () => {
    const { knowledge } = store([], () => [record('c4', 'One class per file', 0.7)]);
    const { fresh } = await new Novelty(knowledge, 0.85).sift([claim('Errors are thrown, not returned')], here);
    expect(fresh).toHaveLength(1);
  });

  test('a backend that ignores the floor still cannot turn a neighbour into a duplicate', async () => {
    const { knowledge } = store([], () => [record('c4', 'One class per file', 0.7)], true);
    const { fresh } = await new Novelty(knowledge, 0.85).sift([claim('Errors are thrown, not returned')], here);
    expect(fresh).toHaveLength(1);
  });

  test('held to the similarity in meaning, not to a blended score', async () => {
    // mem0 adds keyword matches into its score and scales it by what else it
    // found, so the score of one pair moves from store to store.
    const blendedHigh = store([], () => [record('c4', 'One class per file', 0.95, 0.6)], true);
    expect((await new Novelty(blendedHigh.knowledge, 0.75).sift([claim('Each file holds one class')], here)).fresh).toHaveLength(1);

    const blendedLow = store([], () => [record('c4', 'One class per file', 0.49, 0.83)]);
    const { skipped } = await new Novelty(blendedLow.knowledge, 0.75).sift([claim('Each file holds one class')], here);
    expect(skipped[0]!.reason).toBe('similar');
    expect(skipped[0]!.match.similarity).toBe(0.83);
  });

  test('of several close matches, the closest is named', async () => {
    const { knowledge } = store([], () => [
      record('c5', 'Every class has its own file', 0.9, 0.78),
      record('c4', 'One class per file', 0.8, 0.86),
    ]);
    const { skipped } = await new Novelty(knowledge, 0.75).sift([claim('Each file holds one class')], here);
    expect(skipped[0]!.match.id).toBe('c4');
  });

  test('searches by the statement alone, not the stored text with its paths', async () => {
    // Every claim about the same files scored close to the floor when the
    // paths were in the query, related or not.
    const { knowledge, queries } = store([]);
    await new Novelty(knowledge, 0.85).sift([claim('Errors are thrown, not returned')], here);
    expect(queries).toEqual(['Errors are thrown, not returned']);
  });

  test('a floor of 1 checks exact repeats only, and searches nothing', async () => {
    const { knowledge, queries } = store([record('c1', 'DTOs are validated at the edge')], () => [
      record('c4', 'One class per file', 0.99),
    ]);
    const { fresh, skipped } = await new Novelty(knowledge, 1).sift(
      [claim('DTOs are validated at the edge'), claim('Each file holds one class')],
      here,
    );
    expect(queries).toHaveLength(0);
    expect(fresh).toHaveLength(1);
    expect(skipped.map((one) => one.reason)).toEqual(['held']);
  });

  test('an exact repeat is not searched for as well', async () => {
    const { knowledge, queries } = store([record('c1', 'DTOs are validated at the edge')]);
    await new Novelty(knowledge, 0.85).sift([claim('DTOs are validated at the edge')], here);
    expect(queries).toHaveLength(0);
  });
});
