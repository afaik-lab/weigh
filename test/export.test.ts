// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ReviewContext } from '../src/context.js';
import { Correction, Corrections, type CorrectionLabel } from '../src/corrections/index.js';
import { ExportedRuling, RulingCollector, RulingExport, RULINGS_VERSION } from '../src/export/index.js';
import { Finding, FindingSet, StaticFiles, Verdict, type ReportedFinding } from '../src/findings.js';
import type { RepoProfile } from '../src/profile.js';
import { ReviewRecord, ReviewStore, StoredReview } from '../src/record/index.js';
import { CoverageLedger, type ReviewResult } from '../src/reviewer.js';
import { Spend } from '../src/usage.js';
import { VERSION } from '../src/version.js';

const PATH = 'src/cart.ts';
const FILE = ['export function total(items: Item[]): number {', '  let sum = 0;', '  return sum;', '}'].join('\n');
const TARGET = '/Users/alice/work/acme-payments';
const REVIEW_ID = '2026-12-01T10-00-00-000Z-abcd';

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'weigh-export-'));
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
    title: 'Missing null guard on item.price',
    body: 'A null price reaches the multiplication and the total becomes NaN.',
    path: PATH,
    line: 3,
    evidence: [{ path: PATH, line: 3, snippet: '  return sum;' }],
    confidence: 0.8,
    suggestion: 'if (item.price == null) continue;',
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
  scripts: {},
  conventions: [],
  sources: ['package.json'],
};

/** A review of `target` holding these findings, as it would be written. */
function record(findings: Finding[], target = TARGET, id = REVIEW_ID): ReviewRecord {
  const set = new FindingSet(findings);
  const context: ReviewContext = {
    repo: {
      root: target,
      target,
      branch: 'feat/total',
      base: 'main',
      baseSha: 'abcdef1234567890',
      headSha: '1234567890abcdef',
      mergeBase: 'abcdef1234567890',
      uncommitted: false,
    },
    workspace: { mode: 'in-place', reason: 'test', submodules: [] },
    profile,
    files: [],
    diff: '',
    totals: { files: 1, additions: 1, deletions: 0 },
    estimate: { chars: 0, approxTokens: 0, filesOmitted: 0 },
  };
  const coverage = new CoverageLedger([PATH]);
  coverage.record(PATH);
  const result: ReviewResult = {
    findings: set,
    summary: 'One real problem.',
    verdict: Verdict.from('needs_work', set),
    coverage,
    nudges: 0,
    usage: Spend.none(),
    durationMs: 10,
    model: 'claude-sonnet-5-5',
    effort: 'high',
    channel: 'structured',
  };
  return new ReviewRecord(id, context, result, new Date('2026-12-01T10:05:00.000Z'));
}

/** A stored review holding these findings, read back as the store would read it. */
function review(findings: Finding[], run: Record<string, unknown> = {}): StoredReview {
  const json = record(findings).toJSON();
  return StoredReview.parse(JSON.stringify({ ...json, run: { ...json.run, ...run } }));
}

function ruling(
  on: Finding,
  label: CorrectionLabel = 'incorrect',
  reason = 'the guard is at src/dto.ts:12',
  over: { at?: string; branch?: string; target?: string; review?: string } = {},
): Correction {
  return Correction.of({
    label,
    finding: on,
    reason,
    citations: ['src/dto.ts:12'],
    review: over.review ?? REVIEW_ID,
    target: over.target ?? TARGET,
    branch: over.branch ?? 'feat/total',
    by: 'alice',
    at: over.at ?? '2026-12-02T09:00:00.000Z',
  });
}

/** An empty ledger and review store, in a temp directory. */
function stores(): { ledger: Corrections; store: ReviewStore; collector: RulingCollector } {
  const dir = tempDir();
  const ledger = new Corrections(join(dir, 'corrections'));
  const store = new ReviewStore(join(dir, 'reviews'));
  return { ledger, store, collector: new RulingCollector(ledger, store) };
}

const options = { code: false, now: new Date('2026-12-15T23:40:00.000Z'), weigh: '0.7.0' };

describe('ExportedRuling', () => {
  test('joins a ruling to its finding in the stored review', () => {
    const one = finding();
    const json = ExportedRuling.of(ruling(one), review([one], { weigh: '0.7.0' })).toJSON(false);

    expect(json).toEqual({
      fingerprint: one.id,
      repo: ExportedRuling.repoOf(TARGET),
      ruling: { label: 'incorrect', reason: 'the guard is at src/dto.ts:12', at: '2026-12-02T09:00:00.000Z' },
      finding: { title: one.title, severity: 'high', confidence: 0.8, category: 'correctness' },
      review: { id: REVIEW_ID, weigh: '0.7.0', model: 'claude-sonnet-5-5', found: true },
    });
  });

  test('writes the code parts only when asked', () => {
    const one = finding();
    const entry = ExportedRuling.of(ruling(one), review([one]));

    expect(entry.toJSON(false).finding.code).toBeUndefined();
    expect(entry.toJSON(true).finding.code).toEqual({
      path: PATH,
      line: 3,
      body: one.body,
      evidence: [{ path: PATH, line: 3, snippet: '  return sum;' }],
      suggestion: 'if (item.price == null) continue;',
    });
  });

  test('never carries who ruled, the branch, or the repository path', () => {
    const one = finding();
    const text = JSON.stringify(ExportedRuling.of(ruling(one), review([one])).toJSON(true));

    expect(text).not.toContain('alice');
    expect(text).not.toContain('feat/total');
    expect(text).not.toContain('acme-payments');
  });

  test('falls back to the ledger copy when the review is missing', () => {
    const one = finding();
    const entry = ExportedRuling.of(ruling(one));

    expect(entry.found).toBe(false);
    expect(entry.toJSON(true)).toMatchObject({
      finding: {
        title: one.title,
        severity: 'high',
        confidence: null,
        category: 'correctness',
        code: { path: PATH, line: 3, body: null, evidence: null, suggestion: null },
      },
      review: { id: REVIEW_ID, weigh: null, model: null, found: false },
    });
  });

  test('falls back to the ledger copy when the finding is not in the review', () => {
    const one = finding();
    const other = finding({ line: 1, title: 'Another finding' });
    const entry = ExportedRuling.of(ruling(one), review([other]));

    expect(entry.found).toBe(false);
    // The run is still the review's, even when the finding is not in it.
    expect(entry.toJSON(false).review).toEqual({ id: REVIEW_ID, weigh: VERSION, model: 'claude-sonnet-5-5', found: false });
  });

  test('a review from before the weigh version was kept exports it as null', () => {
    const one = finding();
    const json = record([one]).toJSON();
    const { weigh: _, ...run } = json.run;
    const old = StoredReview.parse(JSON.stringify({ ...json, run }));

    expect(ExportedRuling.of(ruling(one), old).toJSON(false).review).toEqual({
      id: REVIEW_ID,
      weigh: null,
      model: 'claude-sonnet-5-5',
      found: true,
    });
  });

  test('the repository hash is stable and does not contain the path', () => {
    expect(ExportedRuling.repoOf(TARGET)).toBe(ExportedRuling.repoOf(TARGET));
    expect(ExportedRuling.repoOf(TARGET)).not.toBe(ExportedRuling.repoOf('/Users/alice/work/other'));
    expect(ExportedRuling.repoOf(TARGET)).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe('RulingExport', () => {
  const one = finding();
  const entries = () => [ExportedRuling.of(ruling(one), review([one])), ExportedRuling.of(ruling(finding({ line: 2 }), 'confirmed', ''))];

  test('writes the header the harness reads', () => {
    const json = RulingExport.of(entries(), options).toJSON();

    expect(json).toMatchObject({
      format: 'weigh-rulings',
      version: RULINGS_VERSION,
      exported: '2026-12-15T23:40:00.000Z',
      weigh: '0.7.0',
      code: false,
    });
    expect(json.rulings).toHaveLength(2);
  });

  test('is pretty-printed, so a tester can read it', () => {
    const text = RulingExport.of(entries(), options).text();
    expect(text.split('\n').length).toBeGreaterThan(20);
    expect(text.endsWith('\n')).toBe(true);
  });

  test('reads back what it wrote, with and without code', () => {
    for (const code of [false, true]) {
      const written = RulingExport.of(entries(), { ...options, code });
      const read = RulingExport.parse(written.text());

      expect(read.toJSON()).toEqual(written.toJSON());
      expect(read.size).toBe(2);
      expect(read.unfound).toBe(1);
    }
  });

  test('refuses a file whose entries carry code it says it does not', () => {
    const json = RulingExport.of(entries(), { ...options, code: true }).toJSON();
    const edited = JSON.stringify({ ...json, code: false });

    expect(() => RulingExport.parse(edited, 'rulings.json')).toThrow(
      'rulings.json: not a rulings export — present, but the file says it carries no code at rulings.0.finding.code',
    );
  });

  test('says when a file is from a later format, not that it is broken', () => {
    const json = RulingExport.of(entries(), options).toJSON();
    const later = JSON.stringify({ ...json, version: RULINGS_VERSION + 1 });

    expect(() => RulingExport.parse(later, 'rulings.json')).toThrow(
      `rulings.json: rulings export version ${RULINGS_VERSION + 1}, and this build reads ${RULINGS_VERSION}`,
    );
  });

  test('refuses text that is not JSON', () => {
    expect(() => RulingExport.parse('{', 'rulings.json')).toThrow('rulings.json: not a rulings export (');
  });
});

describe('RulingCollector', () => {
  test('joins each ruling to the finding in its stored review', () => {
    const { ledger, store, collector } = stores();
    const one = finding();
    store.save(record([one]));
    ledger.record(ruling(one));

    const [entry, ...rest] = collector.of(TARGET);
    expect(rest).toHaveLength(0);
    expect(entry!.found).toBe(true);
    expect(entry!.toJSON(false).finding.confidence).toBe(0.8);
    expect(collector.notes()).toEqual([]);
  });

  test('keeps only the latest ruling on a finding, whatever the branch', () => {
    const { ledger, store, collector } = stores();
    const one = finding();
    store.save(record([one]));
    ledger.record(ruling(one, 'confirmed', '', { at: '2026-12-02T09:00:00.000Z', branch: 'feat/a' }));
    ledger.record(ruling(one, 'incorrect', 'the guard is at src/dto.ts:12', { at: '2026-12-03T09:00:00.000Z', branch: 'feat/b' }));

    const entries = collector.of(TARGET);
    expect(entries.map((one) => one.label)).toEqual(['incorrect']);
  });

  test('writes one entry per finding, oldest ruling first', () => {
    const { ledger, store, collector } = stores();
    const first = finding();
    const second = finding({ line: 1, title: 'Unused parameter' });
    store.save(record([first, second]));
    ledger.record(ruling(second, 'confirmed', '', { at: '2026-12-04T09:00:00.000Z' }));
    ledger.record(ruling(first, 'confirmed', '', { at: '2026-12-02T09:00:00.000Z' }));

    expect(collector.of(TARGET).map((one) => one.fingerprint)).toEqual([first.id, second.id]);
  });

  test('a deleted review still exports its rulings, and says so', () => {
    const { ledger, collector } = stores();
    const one = finding();
    ledger.record(ruling(one));

    const [entry] = collector.of(TARGET);
    expect(entry!.found).toBe(false);
    expect(entry!.toJSON(false).finding).toEqual({
      title: one.title,
      severity: 'high',
      confidence: null,
      category: 'correctness',
    });
    expect(collector.notes()).toEqual([`review ${REVIEW_ID}: No review ${REVIEW_ID} for ${TARGET}`]);
  });

  test('an unreadable review still exports its rulings, and says why', () => {
    const { ledger, store, collector } = stores();
    const one = finding();
    const path = store.save(record([one]));
    writeFileSync(path, '{ not json');
    ledger.record(ruling(one));

    const [entry] = collector.of(TARGET);
    expect(entry!.found).toBe(false);
    expect(collector.notes()).toHaveLength(1);
    expect(collector.notes()[0]).toContain('not a review record');
  });

  test('notes a missing review once, however many rulings point at it', () => {
    const { ledger, collector } = stores();
    const first = finding();
    const second = finding({ line: 1, title: 'Unused parameter' });
    ledger.record(ruling(first));
    ledger.record(ruling(second, 'confirmed', ''));

    expect(collector.of(TARGET)).toHaveLength(2);
    expect(collector.notes()).toHaveLength(1);
  });

  test('everywhere reads every repository, each under its own hash', () => {
    const { ledger, store, collector } = stores();
    const other = '/Users/alice/work/acme-web';
    const one = finding();
    store.save(record([one]));
    store.save(record([one], other, '2026-12-01T11-00-00-000Z-beef'));
    ledger.record(ruling(one));
    ledger.record(ruling(one, 'confirmed', '', { target: other, review: '2026-12-01T11-00-00-000Z-beef' }));

    const entries = collector.everywhere();
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map((one) => one.repo))).toEqual(
      new Set([ExportedRuling.repoOf(TARGET), ExportedRuling.repoOf(other)]),
    );
    expect(entries.every((one) => one.found)).toBe(true);
    expect(collector.of(other).map((one) => one.label)).toEqual(['confirmed']);
  });

  test('a broken ledger line stops the export and names the line', () => {
    const { ledger, collector } = stores();
    ledger.record(ruling(finding()));
    appendFileSync(ledger.fileFor(TARGET), '{ broken\n');

    expect(() => collector.of(TARGET)).toThrow(`${ledger.fileFor(TARGET)}:2: not a correction`);
  });
});

describe('weigh corrections export', () => {
  const cli = join(import.meta.dir, '..', 'src', 'cli.ts');

  /** A WEIGH_HOME with one stored review and one ruling on it, and a directory to run in. */
  function home(target = TARGET): { home: string; cwd: string; one: Finding } {
    const home = tempDir();
    const cwd = tempDir();
    const one = finding();
    new ReviewStore(join(home, 'reviews')).save(record([one], target));
    new Corrections(join(home, 'corrections')).record(ruling(one, 'incorrect', 'the guard is at src/dto.ts:12', { target }));
    return { home, cwd, one };
  }

  function weigh(args: string[], home: string, cwd: string) {
    return spawnSync('bun', ['--env-file=/dev/null', cli, 'corrections', 'export', ...args], {
      cwd,
      encoding: 'utf-8',
      env: { ...process.env, WEIGH_HOME: home },
    });
  }

  test('writes the file, says what is in it, and that nothing was sent', () => {
    const { home: dir, cwd, one } = home();
    const out = weigh(['--all-repos'], dir, cwd);

    expect(out.status).toBe(0);
    const path = join(cwd, 'weigh-rulings.json');
    expect(out.stdout).toContain(`Wrote 1 ruling(s) to `);
    expect(out.stdout).toContain('Nothing has been sent.');
    expect(out.stdout).toContain('Left out: code, file paths, who ruled');

    const file = RulingExport.parse(readFileSync(path, 'utf-8'), path);
    expect(file.code).toBe(false);
    expect(file.rulings.map((entry) => entry.fingerprint)).toEqual([one.id]);
    expect(file.rulings[0]!.found).toBe(true);
  }, 20_000);

  test('adds the code with --include-code', () => {
    const { home: dir, cwd } = home();
    expect(weigh(['--all-repos', '--include-code', '--out', 'mine.json'], dir, cwd).status).toBe(0);

    const json = JSON.parse(readFileSync(join(cwd, 'mine.json'), 'utf-8'));
    expect(json.code).toBe(true);
    expect(json.rulings[0].finding.code.path).toBe(PATH);
  }, 20_000);

  test('does not replace a file without -y', () => {
    const { home: dir, cwd } = home();
    const path = join(cwd, 'weigh-rulings.json');
    writeFileSync(path, 'edited by hand\n');

    const refused = weigh(['--all-repos'], dir, cwd);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('already exists. Pass -y to replace it');
    expect(readFileSync(path, 'utf-8')).toBe('edited by hand\n');

    expect(weigh(['--all-repos', '-y'], dir, cwd).status).toBe(0);
    expect(RulingExport.parse(readFileSync(path, 'utf-8')).size).toBe(1);
  }, 20_000);

  test('--json prints a summary, and warnings stay on stderr', () => {
    const { home: dir, cwd } = home();
    rmSync(join(dir, 'reviews'), { recursive: true });

    const out = weigh(['--all-repos', '--json'], dir, cwd);
    expect(out.status).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      type: 'export',
      // Through realpath: macOS hands a temp directory back as /private/var/...
      path: join(realpathSync(cwd), 'weigh-rulings.json'),
      count: 1,
      unfound: 1,
      code: false,
      notes: [`review ${REVIEW_ID}: No review ${REVIEW_ID} for ${TARGET}`],
    });
    expect(out.stderr).toContain(`Warning: review ${REVIEW_ID}: No review`);
    expect(out.stderr).toContain('1 ruling(s) have no confidence in the file');
  }, 20_000);

  test('with no rulings, says how to make one and writes nothing', () => {
    const dir = tempDir();
    const cwd = tempDir();
    const out = weigh(['--all-repos'], dir, cwd);

    expect(out.status).toBe(0);
    expect(out.stdout).toContain('Nobody has ruled on a finding on this machine yet');
    expect(existsSync(join(cwd, 'weigh-rulings.json'))).toBe(false);
  }, 20_000);

  test('with no rulings, --json prints the same keys as when a file is written', () => {
    const out = weigh(['--all-repos', '--json', '--include-code'], tempDir(), tempDir());

    expect(out.status).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ type: 'export', path: null, count: 0, unfound: 0, code: true, notes: [] });
  }, 20_000);

  test('exports only the repository it is pointed at', () => {
    // A real repository, through realpath, as the command resolves it.
    const root = realpathSync(tempDir());
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    mkdirSync(join(root, 'src'));
    const { home: dir, cwd } = home(root);
    new Corrections(join(dir, 'corrections')).record(ruling(finding(), 'confirmed', '', { target: TARGET }));

    expect(weigh(['--repo', root], dir, cwd).status).toBe(0);
    const file = RulingExport.parse(readFileSync(join(cwd, 'weigh-rulings.json'), 'utf-8'));
    expect(file.rulings.map((entry) => entry.repo)).toEqual([ExportedRuling.repoOf(root)]);
  }, 20_000);

  test('refuses --all-repos with --repo', () => {
    const { home: dir, cwd } = home();
    const out = weigh(['--all-repos', '--repo', cwd], dir, cwd);

    expect(out.status).toBe(1);
    expect(out.stderr).toContain('--all-repos and --repo contradict each other');
  }, 20_000);
});
