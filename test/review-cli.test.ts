// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { buildContext } from '../src/context.js';
import { Correction, Corrections, type CorrectionLabel } from '../src/corrections/index.js';
import { collectDiff } from '../src/diff.js';
import { Finding, FindingSet, StaticFiles, Verdict } from '../src/findings.js';
import { readProfile } from '../src/profile.js';
import { ReviewRecord, ReviewStore } from '../src/record/index.js';
import { ReviewCommand, type ReviewOptions } from '../src/review-cli.js';
import { Refuter } from '../src/refute.js';
import { CoverageLedger, Reviewer } from '../src/reviewer.js';
import { resolveTarget } from '../src/target.js';
import { Spend } from '../src/usage.js';
import { createWorkspace } from '../src/workspace.js';

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'weigh-review-cli-'));
  temps.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return (spawnSync('git', args, { cwd, encoding: 'utf-8' }).stdout ?? '').trim();
}

function commit(root: string, path: string, content: string, message: string): void {
  writeFileSync(join(root, path), content);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', message]);
}

/** A `feature` branch one commit ahead of main. */
function repo(): string {
  const dir = tempDir();
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'test']);
  commit(dir, 'total.ts', 'export const total = 0;\n', 'base');
  git(dir, ['checkout', '-qb', 'feature']);
  commit(dir, 'total.ts', 'export const total = 1;\n', 'change');
  return dir;
}

/** A stored review of the branch as it stands, with one finding left open — or none. */
function reviewed(root: string, clean = false): string {
  const target = resolveTarget({ repo: root });
  const workspace = createWorkspace({ target, includeUncommitted: false });
  try {
    const diff = collectDiff({ root: workspace.root, includeUncommitted: false });
    const context = buildContext({ target, workspace, diff, profile: readProfile(workspace.root) });
    const findings = new FindingSet(clean ? [] : [hardCoded()]);
    const id = ReviewRecord.newId();
    new ReviewStore().save(
      new ReviewRecord(id, context, {
        findings,
        summary: 'One problem.',
        verdict: Verdict.from('needs_work', findings),
        coverage: new CoverageLedger(['total.ts']),
        nudges: 0,
        usage: Spend.none(),
        durationMs: 1,
        model: 'claude-sonnet-5',
        effort: 'high',
        channel: 'structured',
      }),
    );
    return id;
  } finally {
    workspace.cleanup();
  }
}

/** The one finding `reviewed` leaves open. */
function hardCoded(): Finding {
  return Finding.from(
    {
      severity: 'high',
      category: 'correctness',
      title: 'Total is hard-coded',
      body: 'It never sums anything.',
      path: 'total.ts',
      line: 1,
      evidence: [{ path: 'total.ts', line: 1, snippet: 'export const total = 1;' }],
      confidence: 0.8,
      suggestion: null,
    },
    new StaticFiles({ 'total.ts': 'export const total = 1;\n' }),
  );
}

/** A ruling on that finding, recorded at `at`. */
function rule(
  root: string,
  review: string,
  at: string,
  label: CorrectionLabel = 'intentional',
  finding: Finding = hardCoded(),
): void {
  const target = resolveTarget({ repo: root });
  new Corrections().record(
    Correction.of({
      label,
      finding,
      reason: 'the total is a placeholder until the cart lands',
      review,
      target: target.root,
      branch: target.branch,
      by: 'test',
      at,
    }),
  );
}

const later = () => new Date(Date.now() + 60_000).toISOString();

let home: string | undefined;
let written: string[];
let stdout: ReturnType<typeof spyOn>;

beforeEach(() => {
  home = process.env.WEIGH_HOME;
  process.env.WEIGH_HOME = tempDir();
  written = [];
  stdout = spyOn(process.stdout, 'write').mockImplementation(((text: string, done?: (err?: Error) => void) => {
    written.push(String(text));
    done?.();
    return true;
  }) as any);
});

afterEach(() => {
  stdout.mockRestore();
  if (home === undefined) delete process.env.WEIGH_HOME;
  else process.env.WEIGH_HOME = home;
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const review = (root: string, over: Partial<ReviewOptions> = {}) =>
  new ReviewCommand({ repo: root, dryRun: false, json: false, noMemory: true, noProgress: true, ...over }).run();

const stored = (root: string) => new ReviewStore().ids(resolveTarget({ repo: root }).root);

describe('a continuation with nothing new to look at', () => {
  test('stops without a model call and without a record', async () => {
    const root = repo();
    const id = reviewed(root);

    expect(await review(root, { json: true })).toBe(0);

    // A call writes a second record whichever way it goes.
    expect(JSON.parse(written.join(''))).toEqual({ unchanged: { review: id, headSha: git(root, ['rev-parse', 'HEAD']) } });
    expect(stored(root)).toEqual([id]);
  });

  test('a review that found nothing is still where the next one starts', async () => {
    // Treated as no review at all, it sent every later run over the whole branch.
    const root = repo();
    const id = reviewed(root, true);

    expect(await review(root)).toBe(0);
    expect(written.join('')).toContain(`No changes since review ${id}`);
    expect(written.join('')).toContain('it reported no findings');
    expect(stored(root)).toEqual([id]);
  });

  test('says how to review again, and about work the run left out', async () => {
    const root = repo();
    const id = reviewed(root);
    writeFileSync(join(root, 'total.ts'), 'export const total = 2;\n');

    expect(await review(root)).toBe(0);

    const out = written.join('');
    expect(out).toContain(`No changes since review ${id}`);
    expect(out).toContain('1 finding(s) stand');
    expect(out).toContain('--uncommitted');
    expect(out).toContain('--fresh');
  });

  test('a ruling older than the review is nothing new', async () => {
    const root = repo();
    const id = reviewed(root);
    rule(root, id, '2020-01-01T00:00:00.000Z');

    expect(await review(root)).toBe(0);
    expect(written.join('')).toContain(`No changes since review ${id}`);
  });

  test('a ruling that needs no judgement, or changes nothing, is no reason for a call', async () => {
    // wont-fix needs no judgement, and confirmed changes no later review.
    for (const label of ['confirmed', 'wont-fix', 'out-of-scope'] as const) {
      const root = repo();
      const id = reviewed(root);
      rule(root, id, later(), label);

      written = [];
      expect(await review(root)).toBe(0);
      expect(written.join('')).toContain(`No changes since review ${id}`);
    }
  });

  test('a stop says which findings a wont-fix since will take out', async () => {
    // Not applied until a review runs, so listing them as standing would mislead.
    const root = repo();
    const id = reviewed(root);
    rule(root, id, later(), 'wont-fix');

    expect(await review(root)).toBe(0);
    const out = written.join('');
    expect(out).toContain(`No changes since review ${id} at`);
    expect(out).toContain('0 of its 1 finding(s) stand.');
    expect(out).toContain('1 ruled wont-fix or out-of-scope since — they drop out at the next review that runs');

    written = [];
    await review(root, { json: true });
    expect(JSON.parse(written.join('')).unchanged.silenced).toBe(1);
  });

  test('a ruling on a finding this review did not report is no reason for a call', async () => {
    // From another branch, say: intentional reaches every branch, but it
    // cannot answer a finding nobody ruled on.
    const root = repo();
    const id = reviewed(root);
    const elsewhere = Finding.from(
      {
        severity: 'medium',
        category: 'security',
        title: 'Unvalidated input',
        body: 'It trusts the caller.',
        path: 'other.ts',
        line: 1,
        evidence: [],
        confidence: 0.8,
        suggestion: null,
      },
      new StaticFiles({ 'other.ts': 'export const other = 1;\n' }),
    );
    rule(root, 'another-review', later(), 'intentional', elsewhere);

    expect(await review(root)).toBe(0);
    expect(written.join('')).toContain(`No changes since review ${id}`);
  });

  test('a review with no findings stops whatever was ruled since', async () => {
    // There is nothing for a ruling to change.
    const root = repo();
    const id = reviewed(root, true);
    rule(root, id, later());

    expect(await review(root)).toBe(0);
    expect(written.join('')).toContain(`No changes since review ${id}`);
  });

  test('a dry run stops there too', async () => {
    const root = repo();
    reviewed(root);
    expect(await review(root, { dryRun: true })).toBe(0);
    expect(written.join('')).toContain('No changes since review');
  });

  test('a ruling recorded since is something to re-review', async () => {
    const root = repo();
    const id = reviewed(root);
    rule(root, id, later());

    expect(await review(root, { dryRun: true, json: true })).toBe(0);
    const json = JSON.parse(written.join(''));
    expect(json.files).toEqual([]);
    expect(json.carried).toMatchObject({ review: id, findings: 1, rulings: 1 });
    expect(json.carried.rendered).toContain('# Rulings since the last review');
    expect(json.carried.rendered).toContain('the total is a placeholder until the cart lands');

    written = [];
    await review(root, { dryRun: true });
    expect(written.join('')).toMatch(/^re-review {3}no changes; 1 ruling\(s\) recorded since$/m);
  });

  test('an --uncommitted run does not re-review, and says how to', async () => {
    // Its record names no commit, so the next run would continue from the
    // older review, find the same rulings, and re-review again — every run.
    const root = repo();
    const id = reviewed(root);
    rule(root, id, later());

    expect(await review(root, { uncommitted: true })).toBe(0);
    const out = written.join('');
    expect(out).toContain(`No changes since review ${id}`);
    expect(out).toContain('1 ruling(s) recorded since — run without --uncommitted to re-review them.');
    expect(stored(root)).toEqual([id]);

    written = [];
    await review(root, { uncommitted: true, json: true });
    expect(JSON.parse(written.join(''))).toEqual({
      unchanged: { review: id, headSha: git(root, ['rev-parse', 'HEAD']), rulings: 1 },
    });
  });

  test('--fresh is still a whole review, rulings or not', async () => {
    const root = repo();
    const id = reviewed(root);
    rule(root, id, later());

    await review(root, { dryRun: true, json: true, fresh: true });
    const json = JSON.parse(written.join(''));
    expect(json.carried).toBeUndefined();
    expect(json.files.map((f: { path: string }) => f.path)).toEqual(['total.ts']);
  });

  test('a new commit is a change to review', async () => {
    const root = repo();
    reviewed(root);
    commit(root, 'total.ts', 'export const total = 2;\n', 'fix');

    expect(await review(root, { dryRun: true, json: true })).toBe(0);
    expect(JSON.parse(written.join('')).since.sha).toBeDefined();
  });

  test('a dry run previews the findings the review will rule on, and their size', async () => {
    const root = repo();
    const id = reviewed(root);
    commit(root, 'total.ts', 'export const total = 2;\n', 'fix');

    await review(root, { dryRun: true, json: true });
    const json = JSON.parse(written.join(''));
    expect(json.carried).toMatchObject({ review: id, findings: 1 });
    expect(json.carried.rendered).toContain('# Findings from the last review');

    written = [];
    await review(root, { dryRun: true });
    const out = written.join('');
    expect(out).toMatch(new RegExp(`^carried\\s+1 finding\\(s\\) from review ${id} \\([\\d,]+ chars\\)$`, 'm'));
    expect(out).toContain('Total is hard-coded');
  });

  test('a base merged in since is still a continuation, shown only the author’s changes', async () => {
    const root = repo();
    const id = reviewed(root);
    git(root, ['checkout', '-q', 'main']);
    commit(root, 'landed.ts', 'export const landed = true;\n', 'landed on main');
    git(root, ['checkout', '-q', 'feature']);
    git(root, ['merge', '-q', '--no-edit', 'main']);
    commit(root, 'total.ts', 'export const total = 2;\n', 'fix');

    await review(root, { dryRun: true, json: true });
    const json = JSON.parse(written.join(''));
    expect(json.carried).toMatchObject({ review: id, findings: 1 });
    expect(json.files.map((f: { path: string }) => f.path)).toEqual(['total.ts']);
    expect(json.since.movedFrom.base).toBe('main');

    written = [];
    await review(root, { dryRun: true });
    expect(written.join('')).toMatch(/^base moved {2}from main at [0-9a-f]{8}; what it brought in is left out$/m);
  });

  test('a base merged in with nothing else since is no change to review', async () => {
    const root = repo();
    const id = reviewed(root);
    git(root, ['checkout', '-q', 'main']);
    commit(root, 'landed.ts', 'export const landed = true;\n', 'landed on main');
    git(root, ['checkout', '-q', 'feature']);
    git(root, ['merge', '-q', '--no-edit', 'main']);

    expect(await review(root)).toBe(0);
    expect(written.join('')).toContain(`No changes since review ${id}`);
  });

  test('a fresh review says why it could not continue the last one', async () => {
    const root = repo();
    git(root, ['checkout', '-q', 'main']);
    const older = git(root, ['rev-parse', 'HEAD']);
    commit(root, 'landed.ts', 'export const landed = true;\n', 'landed on main');
    git(root, ['checkout', '-q', 'feature']);
    git(root, ['merge', '-q', '--no-edit', 'main']);
    const id = reviewed(root);
    commit(root, 'total.ts', 'export const total = 2;\n', 'fix');
    // An older point on the base: the merge base moves back, not forward.
    git(root, ['branch', 'older', older]);

    await review(root, { dryRun: true, json: true, base: 'older' });
    const json = JSON.parse(written.join(''));
    expect(json.carried).toBeUndefined();
    expect(json.since).toBeUndefined();
    expect(json.refused.review).toBe(id);
    expect(json.refused.reason).toContain('does not come after it');

    written = [];
    await review(root, { dryRun: true, base: 'older' });
    expect(written.join('')).toMatch(new RegExp(`^fresh {7}last review ${id} was against main at merge base `, 'm'));
  });

  test('--fresh reviews the branch whatever came before', async () => {
    const root = repo();
    reviewed(root);
    expect(await review(root, { dryRun: true, json: true, fresh: true })).toBe(0);
    const json = JSON.parse(written.join(''));
    expect(json.totals.files).toBe(1);
    expect(json.carried).toBeUndefined();
  });
});

describe('whether a review is refuted', () => {
  // No model: the review hands back one finding, and a refute pass, if one is
  // started, throws a sentinel. Which of the two the run ends with says
  // whether the pass ran.
  function stubbed() {
    const findings = new FindingSet([
      Finding.from(
        {
          severity: 'high',
          category: 'correctness',
          title: 'Total is hard-coded',
          body: 'It never sums anything.',
          path: 'total.ts',
          line: 1,
          evidence: [{ path: 'total.ts', line: 1, snippet: 'export const total = 1;' }],
          confidence: 0.8,
          suggestion: null,
        },
        new StaticFiles({ 'total.ts': 'export const total = 1;\n' }),
      ),
    ]);
    const reviewer = spyOn(Reviewer.prototype, 'review').mockResolvedValue({
      findings,
      summary: 'One problem.',
      verdict: Verdict.from('needs_work', findings),
      coverage: new CoverageLedger(['total.ts']),
      nudges: 0,
      usage: Spend.none(),
      durationMs: 1,
      model: 'claude-sonnet-5',
      effort: 'high',
      channel: 'structured',
    });
    const refuter = spyOn(Refuter.prototype, 'refute').mockRejectedValue(new Error('refute pass started'));
    return () => {
      reviewer.mockRestore();
      refuter.mockRestore();
    };
  }

  async function refuted(over: Partial<ReviewOptions>, env?: string): Promise<boolean> {
    const previous = process.env.WEIGH_REFUTE;
    if (env === undefined) delete process.env.WEIGH_REFUTE;
    else process.env.WEIGH_REFUTE = env;
    const restore = stubbed();
    try {
      await review(repo(), { json: true, ...over });
      return false;
    } catch (err: any) {
      if (err?.message === 'refute pass started') return true;
      throw err;
    } finally {
      restore();
      if (previous === undefined) delete process.env.WEIGH_REFUTE;
      else process.env.WEIGH_REFUTE = previous;
    }
  }

  test('off unless asked', async () => {
    expect(await refuted({})).toBe(false);
  });

  test('--refute asks for one run', async () => {
    expect(await refuted({ refute: true })).toBe(true);
  });

  test('the refute setting asks for every run', async () => {
    expect(await refuted({}, '1')).toBe(true);
  });

  test('--no-refute wins over the setting, for one run', async () => {
    expect(await refuted({ refute: false }, '1')).toBe(false);
  });
});

describe('the refute flags', () => {
  test('both at once are refused before anything runs', () => {
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const proc = spawnSync('bun', ['--env-file=/dev/null', cli, 'review', '--refute', '--no-refute', '--json'], {
      encoding: 'utf-8',
      env: { ...process.env, WEIGH_HOME: tempDir(), WEIGH_MEMORY: '0' },
      timeout: 20_000,
    });
    expect(proc.status).toBe(1);
    expect(JSON.parse(proc.stdout).message).toMatch(/contradict/);
  }, 20_000);
});

describe('the format a review is printed in', () => {
  // No model: the review hands back one finding, and nothing is refuted.
  function stubbed() {
    const findings = new FindingSet([hardCoded()]);
    return spyOn(Reviewer.prototype, 'review').mockResolvedValue({
      findings,
      summary: 'One problem.',
      verdict: Verdict.from('needs_work', findings),
      coverage: new CoverageLedger(['total.ts']),
      nudges: 0,
      usage: Spend.none(),
      durationMs: 1,
      model: 'claude-sonnet-5',
      effort: 'high',
      channel: 'structured',
    });
  }

  async function printed(over: Partial<ReviewOptions>): Promise<string> {
    const previous = process.env.WEIGH_REFUTE;
    delete process.env.WEIGH_REFUTE;
    const reviewer = stubbed();
    try {
      await review(repo(), over);
      return written.join('');
    } finally {
      reviewer.mockRestore();
      if (previous !== undefined) process.env.WEIGH_REFUTE = previous;
    }
  }

  test('is text by default', async () => {
    const out = await printed({});
    expect(out).toContain('BLOCK');
    expect(out).not.toContain('**BLOCK**');
  });

  test('markdown is the same report for a page', async () => {
    const out = await printed({ format: 'markdown' });
    expect(out.split('\n')[0]).toMatch(/^### 🔴 Block · 1 finding · /);
    expect(out).toContain('**Total is hard-coded**');
  });

  test('--format json prints the stored record, as --json does', async () => {
    const long = JSON.parse(await printed({ format: 'json' }));
    written.length = 0;
    const short = JSON.parse(await printed({ json: true }));
    expect(long.findings[0].title).toBe('Total is hard-coded');
    expect(Object.keys(long)).toEqual(Object.keys(short));
  });

  test('--quiet prints nothing, whatever the format', async () => {
    expect(await printed({ format: 'markdown', quiet: true })).toBe('');
  });

  test('a bad flag is refused before the review runs', async () => {
    const reviewer = stubbed();
    try {
      // Refused as the command is built, before it can start anything.
      expect(() => review(repo(), { json: true, format: 'markdown' })).toThrow('Pass one of them.');
      expect(() => review(repo(), { format: 'pdf' })).toThrow('Unknown format "pdf"');
      expect(reviewer).not.toHaveBeenCalled();
    } finally {
      reviewer.mockRestore();
    }
  });
});
