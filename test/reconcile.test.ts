// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { Finding, FindingSet, StaticFiles, type ReportedFinding } from '../src/findings.js';
import { Outcome, Reconciliation } from '../src/reconcile/index.js';

const PATH = 'total.js';
const FILE = [
  'export function total(items) {',
  '  let sum = 0;',
  '  for (const i of items) sum += parseInt(i.price) * i.qty;',
  '  return sum;',
  '}',
].join('\n');

function reported(over: Partial<ReportedFinding> = {}): ReportedFinding {
  return {
    severity: 'high',
    category: 'correctness',
    title: 'parseInt() truncates decimal prices',
    body: 'Prices with cents are silently floored, so the total is wrong.',
    path: PATH,
    line: 3,
    evidence: [{ path: PATH, line: 3, snippet: '  for (const i of items) sum += parseInt(i.price) * i.qty;' }],
    confidence: 0.9,
    suggestion: null,
    ...over,
  };
}

const finding = (over: Partial<ReportedFinding> = {}) =>
  Finding.from(reported(over), new StaticFiles({ [PATH]: FILE }));

const since = (outcomes: Outcome[], fresh: Finding[] = []) =>
  new Reconciliation('2026-10-18T09-00-00-000Z-a1b2', '2026-10-18T09:00:00.000Z', outcomes, fresh);

describe('what became of one finding', () => {
  test('a claim that still stands says so, whichever way it was recognised', () => {
    // `superseded` counts, and that is the whole point of having it: a finding
    // whose anchor changed without being addressed must not read as resolved.
    expect(new Outcome(finding(), 'open', 'reported again').stands).toBe(true);
    expect(new Outcome(finding(), 'superseded', 'restated at line 7').stands).toBe(true);
  });

  test('a fix and an unanswered question both stop standing', () => {
    expect(new Outcome(finding(), 'fixed', 'the hunk at line 3 replaced it').stands).toBe(false);
    // Not standing is not the same as resolved. `unverified` is the absence of
    // an answer, and the renderer paints it accordingly.
    expect(new Outcome(finding(), 'unverified', 'this run never opened it').stands).toBe(false);
  });

  test('the stored shape carries the fingerprint, the reason, where it was and how bad', () => {
    const json = new Outcome(finding(), 'fixed', 'the hunk at line 3 replaced it').toJSON();
    expect(json).toEqual({
      id: finding().id,
      status: 'fixed',
      reason: 'the hunk at line 3 replaced it',
      path: PATH,
      line: 3,
      title: 'parseInt() truncates decimal prices',
      severity: finding().severity,
    });
  });

  test('a restatement is named by the fingerprint it moved to', () => {
    const restated = finding({ line: 4, title: 'still truncating' });
    const json = new Outcome(finding(), 'superseded', 'restated', restated).toJSON();
    expect(json.restatedAs).toBe(restated.id);
    expect(restated.id).not.toBe(finding().id);
  });
});

describe('what a second opinion is asked about', () => {
  const carried = finding();
  const fresh = finding({ category: 'security', line: 4, title: 'unvalidated input' });
  const restated = finding({ line: 2, title: 'still truncating' });
  const reconciliation = since(
    [
      new Outcome(carried, 'open', 'still there'),
      new Outcome(finding({ category: 'performance' }), 'superseded', 'moved', restated),
    ],
    [fresh],
  );

  test('only what this run reported for the first time', () => {
    const all = new FindingSet([carried, restated, fresh]);
    expect([...reconciliation.newIn(all)].map((f) => f.id)).toEqual([fresh.id]);
  });

  test('a new finding already taken out of the set stays out', () => {
    // A human's ruling can remove it after the reconciliation was formed.
    expect(reconciliation.newIn(new FindingSet([carried, restated])).isEmpty).toBe(true);
  });
});

describe('the comparison as a whole', () => {
  test('it names every status that happened, and the new findings', () => {
    const fresh = finding({ category: 'security', line: 4, title: 'unvalidated input' });
    const reconciliation = since(
      [new Outcome(finding(), 'open', 'reported again'), new Outcome(finding({ line: 4 }), 'fixed', 'gone')],
      [fresh],
    );
    expect(reconciliation.describe()).toBe('1 still open · 1 fixed · 1 new');
    expect(reconciliation.count('open')).toBe(1);
    expect(reconciliation.count('unverified')).toBe(0);
  });

  test('what still stands is listed before what was closed', () => {
    const reconciliation = since([
      new Outcome(finding({ line: 4, title: 'second' }), 'fixed', 'gone'),
      new Outcome(finding(), 'open', 'reported again'),
    ]);
    expect(reconciliation.ordered().map((o) => o.status)).toEqual(['open', 'fixed']);
  });

  test('a run with nothing carried over and nothing new is no comparison at all', () => {
    expect(since([]).isEmpty).toBe(true);
    expect(since([], [finding()]).isEmpty).toBe(false);
  });

  test('the stored shape names the review it was compared against', () => {
    const fresh = finding({ category: 'security', line: 4, title: 'unvalidated input' });
    const json = since([new Outcome(finding(), 'open', 'reported again')], [fresh]).toJSON();
    expect(json.against).toBe('2026-10-18T09-00-00-000Z-a1b2');
    expect(json.at).toBe('2026-10-18T09:00:00.000Z');
    expect(json.new).toEqual([fresh.id]);
    expect(json.outcomes).toHaveLength(1);
    expect(json.since).toBeUndefined();
  });

  test('a run shown only what changed since the last review says where that started', () => {
    const narrowed = new Reconciliation('2026-10-18T09-00-00-000Z-a1b2', '2026-10-18T09:00:00.000Z', [], [], 'fc7510ff');
    expect(narrowed.toJSON().since).toBe('fc7510ff');
  });
});
