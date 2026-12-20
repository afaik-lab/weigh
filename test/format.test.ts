// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ReviewContext } from '../src/context.js';
import { Finding, FindingSet, StaticFiles, Suppression, Verdict, type ReportedFinding } from '../src/findings.js';
import { Formats, JsonFormat, MarkdownFormat, Palette, ReviewRenderer, ReviewView, TextFormat } from '../src/format/index.js';
import { Outcome, Reconciliation } from '../src/reconcile/index.js';
import { ReviewRecord, StoredReview, type RunNotes } from '../src/record/index.js';
import { CoverageLedger, type ReviewResult } from '../src/reviewer.js';
import { Spend } from '../src/usage.js';

const PATH = 'src/total.ts';
const FILE = Array.from({ length: 30 }, (_, i) => `const line${i} = ${i};`).join('\n');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function finding(over: Partial<ReportedFinding> = {}): Finding {
  return Finding.from(
    {
      severity: 'high',
      category: 'correctness',
      title: 'Integer overflow on large quantities',
      body: 'price times qty can exceed Number.MAX_SAFE_INTEGER.',
      path: PATH,
      line: 3,
      evidence: [{ path: PATH, line: 3, snippet: 'const line2 = 2;' }],
      confidence: 0.8,
      suggestion: null,
      ...over,
    },
    new StaticFiles({ [PATH]: FILE }),
  );
}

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
    profile: {
      languages: [],
      packageManager: null,
      testFramework: null,
      testConvention: null,
      scripts: {},
      conventions: [],
      sources: [],
    } as any,
    files: [],
    diff: '',
    totals: { files: 1, additions: 1, deletions: 1 },
    estimate: { chars: 0, approxTokens: 0, filesOmitted: 0 },
  };
}

function result(over: Partial<ReviewResult> = {}): ReviewResult {
  const findings = over.findings ?? new FindingSet([finding(), finding({ severity: 'low', line: 5, title: 'Unused' })]);
  const coverage = new CoverageLedger([PATH]);
  coverage.record(PATH);
  return {
    findings,
    summary: 'One real problem.',
    verdict: Verdict.from(undefined, findings),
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

/** A review the way a run writes it, read back the way `show` reads it. */
function stored(over: Partial<ReviewResult> = {}, notes: RunNotes = {}, path?: string, repo = {}): StoredReview {
  const record = new ReviewRecord('run-1', context(repo), result(over), new Date('2026-10-19T12:00:00.000Z'), notes);
  return StoredReview.parse(JSON.stringify(record.toJSON()), path);
}

/** The same, with a field the record carries edited the way an older build would have written it. */
function older(edit: (json: any) => void, over: Partial<ReviewResult> = {}): StoredReview {
  const json = new ReviewRecord('run-1', context(), result(over)).toJSON() as any;
  edit(json);
  return StoredReview.parse(JSON.stringify(json));
}

const plainText = (review: StoredReview) => new TextFormat(new ReviewRenderer(Palette.plain(), 96)).render(review);

describe('the view of a stored review', () => {
  test('numbers the findings in the order the record stored them', () => {
    const view = ReviewView.of(stored());
    expect(view.numbered.map(([n, f]) => [n, f.title])).toEqual([
      [1, 'Integer overflow on large quantities'],
      [2, 'Unused'],
    ]);
    expect([...view.groups.keys()]).toEqual(['high', 'low']);
  });

  test('reads the verdict the run printed', () => {
    expect(ReviewView.of(stored()).verdict.label).toBe('BLOCK');
  });

  test('the footer says where the review was read from, and nothing when it was not a file', () => {
    expect(ReviewView.of(stored({}, {}, '/home/me/.weigh/reviews/run-1.json')).footer.saved).toBe(
      '/home/me/.weigh/reviews/run-1.json',
    );
    expect(ReviewView.of(stored()).footer).not.toHaveProperty('saved');
  });

  test('a review of the working tree says so in place of a commit', () => {
    expect(ReviewView.of(stored({}, {}, undefined, { uncommitted: true })).footer.head).toBe('working tree');
    expect(ReviewView.of(stored()).footer.head).toBe('12345678');
  });

  test('the floors come from the record, not from whatever is configured now', () => {
    const withheld = new Suppression(finding({ line: 7, title: 'Low', confidence: 0.2 }), 'confidence', 'below');
    const findings = new FindingSet([finding()], [withheld]);
    const footer = ReviewView.of(stored({ findings }, { confidenceFloor: 0.6 })).footer;
    expect(footer.withheld).toEqual({ count: 1, floor: 0.6 });
  });

  test('what was recalled is carried to the footer', () => {
    expect(ReviewView.of(stored({}, { recalled: '2 claims recalled — repo 2' })).footer.recalled).toBe(
      '2 claims recalled — repo 2',
    );
  });

  describe('the review it continued', () => {
    const reconciled = (since?: string) =>
      new Reconciliation('run-0', '2026-10-18T09:00:00.000Z', [], [], since);

    test('names the review', () => {
      expect(ReviewView.of(stored({ reconciled: reconciled() })).footer.continued).toBe('run-0');
    });

    test('and the commit it was shown changes since', () => {
      expect(ReviewView.of(stored({ reconciled: reconciled('fedcba9876543210') })).footer.continued).toBe(
        'run-0 · shown changes since fedcba98',
      );
    });

    test('a re-review names the rulings it was run for, not the commit it was already at', () => {
      const view = ReviewView.of(stored({ reconciled: reconciled('fedcba9876543210') }, { rulings: 2 }));
      expect(view.footer.continued).toBe('run-0 · re-reviewed for 2 ruling(s) recorded since');
    });
  });

  test('a restated finding points at the number this report gave it', () => {
    const now = finding({ severity: 'low', line: 5, title: 'Unused' });
    const prior = finding({ line: 9, title: 'Was here' });
    const reconciled = new Reconciliation('run-0', '2026-10-18T09:00:00.000Z', [new Outcome(prior, 'superseded', 'moved', now)], []);
    const view = ReviewView.of(stored({ findings: new FindingSet([finding(), now]), reconciled }));
    expect(view.reconciled!.lines[0]).toMatchObject({ status: 'superseded', pointer: 2, severity: 'high' });
  });
});

describe('a record from an older build', () => {
  test('without its floors still says what the floor withheld', () => {
    const withheld = new Suppression(finding({ line: 7, title: 'Low', confidence: 0.2 }), 'confidence', 'below');
    const review = older((json) => delete json.run.confidenceFloor, { findings: new FindingSet([finding()], [withheld]) });
    expect(plainText(review)).toContain('1 finding below the confidence floor · listed above');
  });

  test('without the channel leaves the line out rather than guessing', () => {
    const review = older((json) => delete json.run.channel);
    expect(plainText(review)).not.toMatch(/^reported /m);
  });

  test('without the coverage flag still reads as narrowed when it was shown changes since a commit', () => {
    const reconciled = new Reconciliation('run-0', '2026-10-18T09:00:00.000Z', [], [], 'fedcba9876543210');
    const review = older((json) => delete json.coverage.sinceLastReview, { reconciled });
    expect(plainText(review)).toContain('files changed since the last review');
  });

  test('an outcome without a severity takes it from the finding that restated it', () => {
    const now = finding();
    const reconciled = new Reconciliation('run-0', '2026-10-18T09:00:00.000Z', [new Outcome(finding({ line: 9 }), 'open', 'same', now)], []);
    const review = older((json) => delete json.reconciled.outcomes[0].severity, { findings: new FindingSet([now]), reconciled });
    expect(ReviewView.of(review).reconciled!.lines[0]!.severity).toBe('high');
  });

  test('an outcome with no severity and nothing restating it is printed dim, not painted a guess', () => {
    const reconciled = new Reconciliation('run-0', '2026-10-18T09:00:00.000Z', [new Outcome(finding({ line: 9 }), 'open', 'same')], []);
    const review = older((json) => delete json.reconciled.outcomes[0].severity, { reconciled });
    const out = new TextFormat(new ReviewRenderer(Palette.for({ isTTY: true }, {}), 96)).render(review);
    expect(out).toContain('\u001b[2mstill open');
  });
});

describe('the text format', () => {
  test('prints a saved review the same as the run that wrote it', () => {
    // The review command renders the record it has just written; `show`
    // renders the file. One path, so the two cannot drift.
    const dir = mkdtempSync(join(tmpdir(), 'weigh-format-'));
    temps.push(dir);
    const path = join(dir, 'run-1.json');
    const record = new ReviewRecord('run-1', context(), result(), new Date('2026-10-19T12:00:00.000Z'), { recalled: 'r' });
    writeFileSync(path, JSON.stringify(record.toJSON()));
    const atRun = StoredReview.parse(JSON.stringify(record.toJSON()), path);
    expect(plainText(StoredReview.read(path))).toBe(plainText(atRun));
  });

  test('colour follows the stream it is going to', () => {
    expect(TextFormat.for({ isTTY: false }).render(stored())).not.toContain('\u001b[');
  });
});

describe('finding a format by name', () => {
  test('each name gives its format', () => {
    expect(Formats.named('text', { isTTY: false })).toBeInstanceOf(TextFormat);
    expect(Formats.named('markdown', { isTTY: false })).toBeInstanceOf(MarkdownFormat);
    expect(Formats.named('json', { isTTY: false })).toBeInstanceOf(JsonFormat);
  });

  test('text unless asked otherwise', () => {
    expect(Formats.resolve(false, undefined)).toBe('text');
    expect(Formats.resolve(false, 'markdown')).toBe('markdown');
  });

  test('--json is the short way to ask for json', () => {
    expect(Formats.resolve(true, undefined)).toBe('json');
    expect(Formats.resolve(true, 'json')).toBe('json');
  });

  test('--json beside a different --format is refused rather than guessed', () => {
    expect(() => Formats.resolve(true, 'markdown')).toThrow(
      '--json prints JSON, and --format asks for markdown. Pass one of them.',
    );
  });

  test('a name every object has is not a format', () => {
    expect(() => Formats.resolve(false, 'constructor')).toThrow('Unknown format "constructor"');
  });
});
