// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ReviewContext } from '../src/context.js';
import { Finding, FindingSet, StaticFiles, Verdict, type ReportedFinding } from '../src/findings.js';
import { ReviewRecord, ReviewStore } from '../src/record/index.js';
import { CoverageLedger, type ReviewResult } from '../src/reviewer.js';
import { ShowCommand, type ShowOptions } from '../src/show-cli.js';
import { Spend } from '../src/usage.js';

const PATH = 'src/cart.ts';
const FILE = ['export function total(items: Item[]): number {', '  let sum = 0;', '  return sum;', '}'].join('\n');

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'weigh-show-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function finding(over: Partial<ReportedFinding> = {}): Finding {
  return Finding.from(
    {
      severity: 'high',
      category: 'correctness',
      title: 'Missing null guard on item.price',
      body: 'A null price reaches the multiplication and the total becomes NaN.',
      path: PATH,
      line: 3,
      evidence: [{ path: PATH, line: 3, snippet: '  return sum;' }],
      confidence: 0.8,
      suggestion: null,
      ...over,
    },
    new StaticFiles({ [PATH]: FILE }),
  );
}

/** A review of `target` on `branch`, written under `home` the way a run writes one. */
function stored(target: string, branch: string | null, home: string, id: string, title = 'Missing null guard on item.price'): ReviewRecord {
  const set = new FindingSet([finding({ title }), finding({ severity: 'low', line: 2, title: 'Unused accumulator' })]);
  const context = {
    repo: {
      root: target,
      target,
      branch,
      base: 'main',
      baseSha: 'abcdef1234567890',
      headSha: '1234567890abcdef',
      mergeBase: 'abcdef1234567890',
      uncommitted: false,
    },
  } as ReviewContext;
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
    model: 'claude-sonnet-5',
    effort: 'high',
    channel: 'structured',
  };
  const record = new ReviewRecord(id, context, result, new Date('2026-10-22T09:00:00.000Z'));
  new ReviewStore(join(home, 'reviews')).save(record);
  return record;
}

function git(cwd: string, args: string[]): void {
  const proc = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (proc.status !== 0) throw new Error(`git ${args.join(' ')}: ${proc.stderr}`);
}

/** Through realpath: macOS hands back `/private/var/...`, and two spellings are two slugs. */
function repo(branch = 'feat/total'): string {
  const root = realpathSync(tempDir());
  git(root, ['init', '-b', branch]);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, PATH), FILE);
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'one']);
  return root;
}

/** Runs `show` against an isolated ~/.weigh, returning what it printed. */
async function show(home: string, options: Partial<ShowOptions> = {}) {
  const previous = process.env.WEIGH_HOME;
  const written: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.env.WEIGH_HOME = home;
  (process.stdout as any).write = (text: string, cb?: any) => {
    written.push(String(text));
    if (typeof cb === 'function') cb();
    return true;
  };
  try {
    const code = await new ShowCommand({ json: true, ...options }).run();
    return { code, out: written.join('') };
  } finally {
    (process.stdout as any).write = original;
    if (previous === undefined) delete process.env.WEIGH_HOME;
    else process.env.WEIGH_HOME = previous;
  }
}

describe('showing a stored review', () => {
  test('prints the record in the shape review --json printed', async () => {
    const root = repo();
    const home = tempDir();
    const record = stored(root, 'feat/total', home, '2026-10-22T09-00-00-000Z-aaaa');

    const { code, out } = await show(home, { repo: root });
    expect(code).toBe(0);
    // One line, as review --json writes it, and equal to what it wrote.
    expect(out.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(out)).toEqual(JSON.parse(JSON.stringify(record.toJSON())));
  });

  test('#n is findings[n-1], with the fingerprint answer takes', async () => {
    const root = repo();
    const home = tempDir();
    stored(root, 'feat/total', home, '2026-10-22T09-00-00-000Z-aaaa');

    const shown = JSON.parse((await show(home, { repo: root })).out);
    expect(shown.findings[1].title).toBe('Unused accumulator');
    expect(shown.findings[1].id).toBe(finding({ severity: 'low', line: 2, title: 'Unused accumulator' }).id);
  });

  test('with no review named, it is the last review of this branch', async () => {
    const root = repo();
    const home = tempDir();
    stored(root, 'feat/total', home, '2026-10-22T09-00-00-000Z-aaaa', 'older');
    stored(root, 'feat/total', home, '2026-10-22T10-00-00-000Z-bbbb', 'newer');
    stored(root, 'other', home, '2026-10-22T11-00-00-000Z-cccc', 'another branch');

    const shown = JSON.parse((await show(home, { repo: root })).out);
    expect(shown.id).toBe('2026-10-22T10-00-00-000Z-bbbb');
    expect(shown.findings[0].title).toBe('newer');
  });

  test('a named review is the one shown, not the latest', async () => {
    const root = repo();
    const home = tempDir();
    stored(root, 'feat/total', home, '2026-10-22T09-00-00-000Z-aaaa', 'older');
    stored(root, 'feat/total', home, '2026-10-22T10-00-00-000Z-bbbb', 'newer');

    const shown = JSON.parse((await show(home, { repo: root, review: '2026-10-22T09-00-00-000Z-aaaa' })).out);
    expect(shown.findings[0].title).toBe('older');
  });

  test('an id alone is enough, whichever repository it belongs to', async () => {
    // No --repo and not run from inside the repository: an id is what the
    // report printed, and the person holding one should not need the checkout.
    const home = tempDir();
    stored('/code/elsewhere', 'main', home, '2026-10-22T09-00-00-000Z-aaaa');

    const shown = JSON.parse((await show(home, { review: '2026-10-22T09-00-00-000Z-aaaa' })).out);
    expect(shown.repo.target).toBe('/code/elsewhere');
  });

  test('a review that does not exist is refused by name', async () => {
    const home = tempDir();
    await expect(show(home, { review: 'nope' })).rejects.toThrow(/No review nope/);
  });

  test('a branch never reviewed is refused, saying how to name one', async () => {
    const root = repo();
    const home = tempDir();
    await expect(show(home, { repo: root })).rejects.toThrow(/No stored review of feat\/total.*by its id/);
  });

});

describe('the format it is printed in', () => {
  test('is text by default: the report the run printed', async () => {
    const root = repo();
    const home = tempDir();
    stored(root, 'feat/total', home, '2026-10-22T09-00-00-000Z-aaaa');
    const { code, out } = await show(home, { repo: root, json: false });
    expect(code).toBe(0);
    expect(out).toContain('BLOCK');
    expect(out).toContain('Missing null guard on item.price');
    // Read back from a file, so the footer says where it was kept.
    expect(out).toContain('2026-10-22T09-00-00-000Z-aaaa.json');
  });

  test('markdown is the same review for a page', async () => {
    const root = repo();
    const home = tempDir();
    stored(root, 'feat/total', home, '2026-10-22T09-00-00-000Z-aaaa');
    const { out } = await show(home, { repo: root, json: false, format: 'markdown' });
    expect(out.split('\n')[0]).toMatch(/^### 🔴 Block · 2 findings · /);
    expect(out).toContain('**Unused accumulator**');
    expect(out).not.toContain('\u001b[');
  });

  test('--format json and --json print the same bytes', async () => {
    const root = repo();
    const home = tempDir();
    stored(root, 'feat/total', home, '2026-10-22T09-00-00-000Z-aaaa');
    const short = (await show(home, { repo: root })).out;
    const long = (await show(home, { repo: root, json: false, format: 'json' })).out;
    expect(long).toBe(short);
    expect(await show(home, { repo: root, format: 'json' })).toEqual({ code: 0, out: short });
  });

  test('--json beside a different --format is refused rather than guessed', async () => {
    const home = tempDir();
    await expect(show(home, { review: 'any', format: 'markdown' })).rejects.toThrow(
      '--json prints JSON, and --format asks for markdown. Pass one of them.',
    );
  });

  test('an unknown format is refused before any review is looked up', async () => {
    const home = tempDir();
    await expect(show(home, { review: 'nope', json: false, format: 'pdf' })).rejects.toThrow(
      'Unknown format "pdf". Use one of: text, markdown, json.',
    );
  });
});

describe('the command line', () => {
  test('show is a command, not a prompt', () => {
    // Before show existed, `weigh show` was a question for the model. With
    // no review stored it must fail fast, and say why, without a model call.
    const home = tempDir();
    const root = repo();
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const proc = spawnSync('bun', ['--env-file=/dev/null', cli, 'show', '--json', '--repo', root], {
      encoding: 'utf-8',
      env: { ...process.env, WEIGH_HOME: home, WEIGH_MEMORY: '0' },
      timeout: 20_000,
    });
    expect(proc.status).toBe(1);
    expect(JSON.parse(proc.stdout)).toEqual({ type: 'error', message: expect.stringMatching(/No stored review of feat\/total/) });
  }, 20_000);

  test('--format json reports its errors as JSON, as --json does', () => {
    const home = tempDir();
    const root = repo();
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const proc = spawnSync('bun', ['--env-file=/dev/null', cli, 'show', '--format', 'json', '--repo', root], {
      encoding: 'utf-8',
      env: { ...process.env, WEIGH_HOME: home, WEIGH_MEMORY: '0' },
      timeout: 20_000,
    });
    expect(proc.status).toBe(1);
    expect(JSON.parse(proc.stdout)).toEqual({ type: 'error', message: expect.stringMatching(/No stored review of feat\/total/) });
  }, 20_000);
});
