// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ReviewContext } from '../src/context.js';
import {
  Finding,
  FindingSet,
  StaticFiles,
  Suppression,
  Verdict,
  type ReportedFinding,
} from '../src/findings.js';
import type { RepoProfile } from '../src/profile.js';
import { Reconciliation } from '../src/reconcile/index.js';
import { ReviewRecord, ReviewStore, StoredReview } from '../src/record/index.js';
import { CoverageLedger, type ReviewResult } from '../src/reviewer.js';
import { Spend } from '../src/usage.js';
import { VERSION } from '../src/version.js';

const PATH = 'src/total.ts';
const FILE = ['export function total(items: Item[]): number {', '  let sum = 0;', '  return sum;', '}'].join('\n');

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'weigh-record-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function reported(over: Partial<ReportedFinding> = {}): ReportedFinding {
  return {
    severity: 'high',
    category: 'correctness',
    title: 'Integer overflow on large quantities',
    body: 'price times qty can exceed Number.MAX_SAFE_INTEGER, and the result is silently wrong.',
    path: PATH,
    line: 3,
    evidence: [{ path: PATH, line: 3, snippet: '  return sum;' }],
    confidence: 0.8,
    suggestion: null,
    ...over,
  };
}

const finding = (over: Partial<ReportedFinding> = {}) =>
  Finding.from(reported(over), new StaticFiles({ [PATH]: FILE }));

const profile: RepoProfile = {
  languages: ['typescript'],
  packageManager: 'bun',
  testFramework: null,
  testConvention: '*.test.ts',
  scripts: { test: 'bun test' },
  conventions: ['TypeScript strict mode'],
  sources: ['package.json'],
};

function context(over: Partial<ReviewContext['repo']> = {}): ReviewContext {
  return {
    repo: {
      root: '/workspace/abc',
      target: '/code/app',
      branch: 'feat/total',
      base: 'main',
      baseSha: 'abcdef1234567890',
      headSha: '1234567890abcdef',
      mergeBase: 'abcdef1234567890',
      uncommitted: false,
      ...over,
    },
    workspace: { mode: 'worktree', reason: 'reviewing a commit', submodules: [] },
    profile,
    files: [],
    diff: '',
    totals: { files: 1, additions: 3, deletions: 1 },
    estimate: { chars: 0, approxTokens: 0, filesOmitted: 0 },
  };
}

function result(over: Partial<ReviewResult> = {}): ReviewResult {
  const findings = over.findings ?? new FindingSet([finding(), finding({ severity: 'low', line: 2 })]);
  const coverage = new CoverageLedger([PATH, 'bun.lock']);
  coverage.record(PATH);
  return {
    findings,
    summary: 'One real problem in the total.',
    verdict: Verdict.from('needs_work', findings),
    coverage,
    nudges: 0,
    usage: Spend.none(),
    durationMs: 1234,
    model: 'claude-sonnet-5',
    effort: 'high',
    channel: 'structured',
    ...over,
  };
}

const record = (over: Partial<ReviewResult> = {}, id = 'run-1') =>
  new ReviewRecord(id, context(), result(over), new Date('2026-10-19T12:00:00.000Z'));

describe("a run's name", () => {
  test('is minted from the clock, not from a session file', () => {
    expect(ReviewRecord.newId(new Date('2026-10-19T12:00:00.000Z'))).toStartWith('2026-10-19T12-00-00-000Z-');
  });

  test('sorts chronologically as a filename', () => {
    const first = ReviewRecord.newId(new Date('2026-10-19T12:00:00.000Z'));
    const second = ReviewRecord.newId(new Date('2026-10-19T12:00:00.001Z'));
    expect([second, first].sort()).toEqual([first, second]);
  });

  test('two runs in the same millisecond are two runs', () => {
    const now = new Date('2026-10-19T12:00:00.000Z');
    const ids = new Set(Array.from({ length: 50 }, () => ReviewRecord.newId(now)));
    expect(ids.size).toBeGreaterThan(40);
  });
});

describe('the stored shape', () => {
  test('is the --json shape, with an id and a timestamp', () => {
    const json = record().toJSON();
    expect(json.version).toBe(1);
    expect(json.id).toBe('run-1');
    expect(json.at).toBe('2026-10-19T12:00:00.000Z');
    expect(Object.keys(json)).toContain('summary');
    expect(json.coverage).toEqual({
      changed: 2,
      opened: [PATH],
      unopened: ['bun.lock'],
      ratio: 0.5,
      sinceLastReview: false,
    });
    expect(json.run.model).toBe('claude-sonnet-5');
  });

  test('says which weigh ran the review', () => {
    expect(record().toJSON().run.weigh).toBe(VERSION);
  });

  test('a record from before the weigh version was kept still reads', () => {
    const json = record().toJSON();
    const { weigh: _, ...run } = json.run;
    const review = StoredReview.parse(JSON.stringify({ ...json, run }));
    expect(review.id).toBe('run-1');
    expect(review.run.weigh).toBeUndefined();
  });

  test('says which repository the review is about, not which workspace it read', () => {
    // In worktree mode `root` is a disposable checkout. A review keyed to it
    // would never be found again.
    const json = record().toJSON();
    expect(json.repo.target).toBe('/code/app');
    expect(json.repo.root).toBe('/workspace/abc');
  });

  test('leaves out the suppressed block when nothing was taken away', () => {
    expect(record().toJSON().suppressed).toBeUndefined();
  });

  test('carries what was taken away, with the ground and the reason', () => {
    const kept = finding();
    const dropped = finding({ severity: 'low', line: 2 });
    const findings = new FindingSet([kept], [new Suppression(dropped, 'code', 'the guard it claims is missing is on line 2')]);
    const json = record({ findings }).toJSON();
    expect(json.suppressed).toHaveLength(1);
    expect(json.suppressed![0]!.ground).toBe('code');
    expect(json.suppressed![0]!.reason).toContain('the guard');
  });

  test('a review that did not finish is stored as one', () => {
    const findings = new FindingSet([finding()]);
    const json = record({
      findings,
      verdict: Verdict.stopped(findings),
      stopped: { reason: 'cost', detail: 'It hit the --max-cost ceiling.' },
    }).toJSON();
    expect(json.stopped?.reason).toBe('cost');
    expect(json.verdict.complete).toBe(false);
    // The same guarantee the live verdict makes: no level to gate on.
    expect(json.verdict.level).toBeUndefined();
  });
});

describe('reading one back', () => {
  const roundTrip = (over: Partial<ReviewResult> = {}) =>
    StoredReview.parse(JSON.stringify(record(over).toJSON()));

  test("a finding's fingerprint survives the round trip", () => {
    // The claim the refute pass was deferred on: a stored finding is the same
    // finding, by name, without the tree it was found in.
    const live = [...result().findings];
    const stored = roundTrip().findings();
    expect(stored.map((f) => f.id)).toEqual(live.map((f) => f.id));
    expect(stored[0]!.anchor.text).toBe(live[0]!.anchor.text);
  });

  test('findings come back in the order the report numbered them', () => {
    const stored = roundTrip();
    expect(stored.numbered(1)!.severity).toBe('high');
    expect(stored.numbered(2)!.severity).toBe('low');
    expect(stored.numbered(3)).toBeUndefined();
  });

  test('a reference that is not a finding number resolves to nothing', () => {
    const stored = roundTrip();
    expect(stored.numbered(0)).toBeUndefined();
    expect(stored.numbered(-1)).toBeUndefined();
    expect(stored.numbered(1.5)).toBeUndefined();
  });

  test('suppressions come back whole', () => {
    const findings = new FindingSet(
      [finding()],
      [new Suppression(finding({ severity: 'low', line: 2 }), 'convention', 'the repo does this everywhere')],
    );
    const [suppression] = roundTrip({ findings }).suppressed();
    expect(suppression!.ground).toBe('convention');
    expect(suppression!.reason).toBe('the repo does this everywhere');
    expect(suppression!.finding.severity).toBe('low');
  });

  test('fields this build does not know are kept, not dropped', () => {
    // The validated view is narrower than the file on purpose. Returning the
    // parsed view as the record would silently delete whatever a later build
    // added, the first time an older one read it.
    const json = { ...record().toJSON(), fromALaterBuild: 'kept' };
    const stored = StoredReview.parse(JSON.stringify(json));
    expect((stored.toJSON() as Record<string, unknown>).fromALaterBuild).toBe('kept');
  });

  test('where a narrowed continuation started survives the round trip, and older records lack it', () => {
    const since = (sha?: string) => {
      const reconciled = new Reconciliation('run-0', '2026-10-18T09:00:00.000Z', [], [], sha);
      const stored = roundTrip({ reconciled }).toJSON() as { reconciled: { since?: string } };
      return stored.reconciled.since;
    };
    expect(since('fc7510ff')).toBe('fc7510ff');
    expect(since()).toBeUndefined();
  });

  test('a record from a later build says so rather than reading as malformed', () => {
    const json = { ...record().toJSON(), version: 2 };
    expect(() => StoredReview.parse(JSON.stringify(json), 'r.json')).toThrow(/version 2/);
  });

  test('anything else is refused, with where it went wrong', () => {
    const json: Record<string, unknown> = { ...record().toJSON() };
    delete json.findings;
    expect(() => StoredReview.parse(JSON.stringify(json), 'r.json')).toThrow(/not a review record/);
    expect(() => StoredReview.parse('not json at all', 'r.json')).toThrow(/not a review record/);
  });
});

describe('the store', () => {
  test('two checkouts of the same project are two repositories', () => {
    // Same basename, different trees. Reconciling one against the other would
    // report fixes that never happened.
    expect(ReviewStore.slug('/code/app')).not.toBe(ReviewStore.slug('/elsewhere/app'));
    expect(ReviewStore.slug('/code/app')).toStartWith('app-');
  });

  test('a review lands under the repository it is about, named by the run', () => {
    const store = new ReviewStore(tempDir());
    const path = store.save(record({}, 'run-1'));
    expect(path).toBe(join(store.dirFor('/code/app'), 'run-1.json'));
    expect(JSON.parse(readFileSync(path, 'utf-8')).id).toBe('run-1');
  });

  test('ids are oldest first, and the newest is the latest', () => {
    const store = new ReviewStore(tempDir());
    store.save(record({}, '2026-10-19T12-00-00-000Z'));
    store.save(record({}, '2026-10-18T09-00-00-000Z'));
    expect(store.ids('/code/app')).toEqual(['2026-10-18T09-00-00-000Z', '2026-10-19T12-00-00-000Z']);
    expect(store.latest('/code/app')!.id).toBe('2026-10-19T12-00-00-000Z');
  });

  test('a record the store cannot read is skipped, not the end of the search', () => {
    const store = new ReviewStore(tempDir());
    store.save(record({}, '2026-10-18T09-00-00-000Z'));
    writeFileSync(join(store.dirFor('/code/app'), '2026-10-19T12-00-00-000Z.json'), '{"truncat');
    expect(store.latest('/code/app')!.id).toBe('2026-10-18T09-00-00-000Z');
  });

  test('the history of a branch is newest first, and leaves out other branches', () => {
    const store = new ReviewStore(tempDir());
    store.save(record({}, '2026-10-18T09-00-00-000Z'));
    store.save(record({}, '2026-10-19T12-00-00-000Z'));
    store.save(record({}, '2026-10-20T08-00-00-000Z'));
    writeFileSync(join(store.dirFor('/code/app'), '2026-10-21T08-00-00-000Z.json'), '{"truncat');
    const branch = store.latest('/code/app')!.repo.branch!;
    expect([...store.history('/code/app', branch)].map((r) => r.id)).toEqual([
      '2026-10-20T08-00-00-000Z',
      '2026-10-19T12-00-00-000Z',
      '2026-10-18T09-00-00-000Z',
    ]);
    expect([...store.history('/code/app', 'some/other-branch')]).toEqual([]);
  });

  test('a repository with no reviews has none, rather than failing', () => {
    const store = new ReviewStore(tempDir());
    expect(store.ids('/code/app')).toEqual([]);
    expect(store.latest('/code/app')).toBeUndefined();
  });

  test('a review is found by the id the report printed', () => {
    const store = new ReviewStore(tempDir());
    store.save(record({}, 'run-1'));
    expect(store.load('run-1').id).toBe('run-1');
    expect(store.load('run-1', '/code/app').id).toBe('run-1');
    expect(store.load(store.dirFor('/code/app') + '/run-1.json').id).toBe('run-1');
  });

  test('an id nothing wrote says where it was looked for', () => {
    const store = new ReviewStore(tempDir());
    store.save(record({}, 'run-1'));
    expect(() => store.load('run-2')).toThrow(/No review run-2/);
    expect(() => store.load('run-2', '/code/app')).toThrow(/No review run-2 for \/code\/app/);
  });

  test('a stored review is never overwritten by another', () => {
    // Unreachable in practice — it takes two runs in the same millisecond
    // drawing the same suffix. It fails loudly rather than putting one
    // review's findings under another review's name.
    const store = new ReviewStore(tempDir());
    const first = store.save(record({}, 'run-1'));
    expect(() => store.save(record({}, 'run-1'))).toThrow(/already stored/);
    expect(JSON.parse(readFileSync(first, 'utf-8')).id).toBe('run-1');
  });

  test('a record written by hand is read like any other', () => {
    const dir = tempDir();
    const store = new ReviewStore(dir);
    const path = join(store.dirFor('/code/app'), 'by-hand.json');
    store.save(record({}, 'run-1'));
    writeFileSync(path, JSON.stringify({ ...record({}, 'by-hand').toJSON() }));
    expect(store.load('by-hand').id).toBe('by-hand');
  });
});

describe('what printing a review again needs', () => {
  const reread = (r: ReviewRecord) => StoredReview.parse(JSON.stringify(r.toJSON()));

  describe('the verdict', () => {
    test('reads back as the one the run printed', () => {
      const verdict = reread(record()).verdict();
      expect(verdict.level).toBe('block');
      expect(verdict.reported).toBe('needs_work');
      expect(verdict.raised).toBe(true);
      expect(verdict.label).toBe('BLOCK');
    });

    test('an unfinished review reads back as unfinished', () => {
      const findings = new FindingSet([finding()]);
      const verdict = reread(record({ findings, verdict: Verdict.stopped(findings) })).verdict();
      expect(verdict.complete).toBe(false);
      expect(verdict.label).toBe('INCOMPLETE');
      expect(verdict.level).toBe('block');
    });

    test('a verdict a second pass lowered keeps the level it came down from', () => {
      const before = new FindingSet([finding()]);
      const after = new FindingSet([finding({ severity: 'low' })]);
      const lowered = Verdict.from(undefined, before).afterRefute(before, after);
      const verdict = reread(record({ findings: after, verdict: lowered })).verdict();
      expect(verdict.level).toBe('approve');
      expect(verdict.loweredFrom).toBe('block');
    });

    test('an older verdict without `complete` or `lowered` still reads', () => {
      const json = record().toJSON();
      json.verdict = { level: 'approve', raised: false };
      expect(StoredReview.parse(JSON.stringify(json)).verdict().label).toBe('APPROVE');
    });

    test('a damaged verdict refuses the report, not the record', () => {
      const json = record().toJSON();
      json.verdict = { level: 'maybe' };
      const stored = StoredReview.parse(JSON.stringify(json), '/tmp/run-1.json');
      expect(stored.findings()).toHaveLength(2);
      expect(() => stored.verdict()).toThrow('/tmp/run-1.json: not a stored verdict');
    });
  });

  describe('the run notes', () => {
    const noted = (notes: ConstructorParameters<typeof ReviewRecord>[4], over: Partial<ReviewResult> = {}) =>
      new ReviewRecord('run-1', context(), result(over), new Date('2026-10-19T12:00:00.000Z'), notes).toJSON();

    test('carry the floors and what was recalled', () => {
      const json = noted({ confidenceFloor: 0.6, rereviewConfidenceFloor: 0.8, recalled: '2 claims recalled — repo 2' });
      expect(json.run.confidenceFloor).toBe(0.6);
      expect(json.run.rereviewConfidenceFloor).toBe(0.8);
      expect(json.run.recalled).toBe('2 claims recalled — repo 2');
    });

    test('a floor of 0 is still a floor, and is kept', () => {
      expect(noted({ confidenceFloor: 0 }).run.confidenceFloor).toBe(0);
    });

    test('leave nothing behind when none were given', () => {
      const json = noted(undefined);
      expect(json.run).not.toHaveProperty('confidenceFloor');
      expect(json.run).not.toHaveProperty('recalled');
    });

    test('a re-review says how many rulings it was run for, beside the reconciliation', () => {
      const reconciled = new Reconciliation('run-0', '2026-10-18T09:00:00.000Z', [], []);
      expect(noted({ rulings: 2 }, { reconciled }).reconciled?.rulings).toBe(2);
      expect(noted({}, { reconciled }).reconciled).not.toHaveProperty('rulings');
    });

    test('coverage says when it counted only the files since the last review', () => {
      const coverage = new CoverageLedger([PATH], true);
      expect(noted({}, { coverage }).coverage.sinceLastReview).toBe(true);
    });
  });

  test('a record from before any of this still loads', () => {
    const json = record().toJSON() as any;
    delete json.coverage.sinceLastReview;
    json.run = { model: 'claude-sonnet-5', usage: { inputTokens: 1 } };
    const reconciled = new Reconciliation('run-0', '2026-10-18T09:00:00.000Z', [], []).toJSON();
    json.reconciled = { ...reconciled, outcomes: [{ id: 'f1', status: 'open', reason: 'r', path: PATH, line: 3, title: 't' }] };
    const stored = StoredReview.parse(JSON.stringify(json));
    expect(stored.id).toBe('run-1');
    expect(stored.verdict().label).toBe('BLOCK');
  });
});
