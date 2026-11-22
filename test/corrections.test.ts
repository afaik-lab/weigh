// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadConfig } from '../src/config.js';
import type { ReviewContext } from '../src/context.js';
import {
  Correction,
  CorrectionSet,
  Corrections,
  FollowUp,
  LABEL_RULES,
  CORRECTION_LABELS,
  type CorrectionLabel,
} from '../src/corrections/index.js';
import { FollowUpCommand } from '../src/follow-up-cli.js';
import { Finding, FindingSet, StaticFiles, Verdict, type ReportedFinding } from '../src/findings.js';
import type { RepoProfile } from '../src/profile.js';
import { ReviewRecord, ReviewStore } from '../src/record/index.js';
import { CoverageLedger, type ReviewResult } from '../src/reviewer.js';
import { Spend } from '../src/usage.js';

const PATH = 'src/cart.ts';
const FILE = ['export function total(items: Item[]): number {', '  let sum = 0;', '  return sum;', '}'].join('\n');

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nimbus-corrections-'));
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
  scripts: {},
  conventions: [],
  sources: ['package.json'],
};

function storedReview(target: string, branch: string | null, dir: string, findings = [finding(), finding({ severity: 'low', line: 2 })]): string {
  const set = new FindingSet(findings);
  const context: ReviewContext = {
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
    model: 'claude-sonnet-5',
    effort: 'high',
    channel: 'structured',
  };
  const record = new ReviewRecord('2026-10-22T09-00-00-000Z-aaaa', context, result, new Date('2026-10-22T09:00:00.000Z'));
  new ReviewStore(join(dir, 'reviews')).save(record);
  return record.toJSON().id;
}

function git(cwd: string, args: string[]): void {
  const proc = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (proc.status !== 0) throw new Error(`git ${args.join(' ')}: ${proc.stderr}`);
}

/**
 * A repository on a branch, with the file the findings are about.
 *
 * Through realpath, because the command resolves its target through git and
 * macOS hands back `/private/var/...` for a temp directory — two spellings of
 * one path are two repository slugs, and the review would never be found.
 */
function repo(branch = 'feat/total'): string {
  const root = realpathSync(tempDir());
  git(root, ['init', '-b', branch]);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, PATH), FILE);
  writeFileSync(join(root, 'src', 'dto.ts'), 'export type Dto = { price: string };\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'one']);
  return root;
}

/** Runs a follow-up against an isolated ~/.nimbus, returning what it printed. */
async function followUp(message: string, root: string, home: string, over: { review?: string } = {}) {
  const previous = process.env.NIMBUS_HOME;
  const written: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.env.NIMBUS_HOME = home;
  (process.stdout as any).write = (text: string, cb?: any) => {
    written.push(String(text));
    if (typeof cb === 'function') cb();
    return true;
  };
  try {
    // Memory off: these tests are about the ledger, and a promotion would
    // write a claim into whatever store this machine has configured.
    const config = loadConfig();
    config.memory.enabled = false;
    const code = await new FollowUpCommand(
      {
        message,
        repo: root,
        json: false,
        ...(over.review && { review: over.review }),
      },
      config,
    ).run();
    return { code, out: written.join('') };
  } finally {
    (process.stdout as any).write = original;
    if (previous === undefined) delete process.env.NIMBUS_HOME;
    else process.env.NIMBUS_HOME = previous;
  }
}

describe('what a person can say', () => {
  test('a number and a label is a ruling', () => {
    const [one] = FollowUp.parse('#3 is intentional').attributions;
    expect(one).toEqual({ ref: { number: 3 }, label: 'intentional', citations: [] });
  });

  test('the words after the label are kept as the reason', () => {
    const [one] = FollowUp.parse('#3 is intentional, we validate at the edge').attributions;
    expect(one!.reason).toBe('we validate at the edge');
  });

  test('a path in the words is a citation', () => {
    const [one] = FollowUp.parse('#1 is incorrect — the guard is at src/cart.ts:40').attributions;
    expect(one!.label).toBe('incorrect');
    expect(one!.citations).toEqual(['src/cart.ts:40']);
    expect(one!.reason).toBe('the guard is at src/cart.ts:40');
  });

  test('"incorrect" is not read as "correct"', () => {
    // The shorter phrase sits inside the longer one, and reading it would
    // invert the meaning: a misreading recorded as agreement.
    expect(FollowUp.parse('#2 is incorrect, see src/cart.ts').attributions[0]!.label).toBe('incorrect');
    expect(FollowUp.parse('#2 is correct').attributions[0]!.label).toBe('confirmed');
  });

  test('the ways people decline', () => {
    const label = (text: string) => FollowUp.parse(text).attributions[0]!.label;
    expect(label("#4 won't fix")).toBe('wont-fix');
    expect(label('#4 wont fix for now')).toBe('wont-fix');
    expect(label('#5 is out of scope')).toBe('out-of-scope');
    expect(label('#5 not this change')).toBe('out-of-scope');
    expect(label('#6 good catch')).toBe('confirmed');
    expect(label('#7 by design')).toBe('intentional');
  });

  test('the label may come before the number', () => {
    const [one] = FollowUp.parse('intentional, #3 — that is the house style').attributions;
    expect(one!.ref).toEqual({ number: 3 });
    expect(one!.label).toBe('intentional');
  });

  test('one message can rule on several findings', () => {
    const { attributions } = FollowUp.parse('#1 is intentional, house style. #2 is out of scope');
    expect(attributions.map((a) => [a.ref, a.label])).toEqual([
      [{ number: 1 }, 'intentional'],
      [{ number: 2 }, 'out-of-scope'],
    ]);
  });

  test('a fingerprint says which finding as well as a number does', () => {
    const [one] = FollowUp.parse('6c349617bd72d368 is intentional, house style').attributions;
    expect(one!.ref).toEqual({ fingerprint: '6c349617bd72d368' });
  });

  test('a message naming no finding is refused, with the form', () => {
    expect(() => FollowUp.parse('that one is intentional')).toThrow(/#3 is intentional/);
  });

  test('a message whose label is not in the vocabulary is refused, with the vocabulary', () => {
    try {
      FollowUp.parse('#3 is fine I think');
      throw new Error('should have refused');
    } catch (err: any) {
      expect(err.message).toContain('wont-fix');
      expect(err.message).toContain('the review misread the code');
    }
  });

  test('two labels about one finding is refused rather than guessed', () => {
    // Either reading silences or fails to silence a finding, so the coin toss
    // is not ours to make.
    expect(() => FollowUp.parse('#3 is intentional but also out of scope')).toThrow(/say one thing/);
  });

  test('a label is a word, not a substring of one', () => {
    // "we validate at the edge" read as `valid` is a reason being counted as a
    // second label, and the message refused for saying two things.
    const [one] = FollowUp.parse('#1 is intentional, we validate at the edge').attributions;
    expect(one!.label).toBe('intentional');
    expect(one!.reason).toBe('we validate at the edge');
    // And "unintended" is not "intended" with more letters: it says the
    // opposite, so it is refused rather than recorded as a convention.
    expect(() => FollowUp.parse('#2 is unintended')).toThrow(/cannot tell what you are saying/);
  });

  test('a label said twice is one ruling, and the second saying stays in the reason', () => {
    // Measured: this message saved "wont-fix, real bug but we it on this
    // branch" — the label's name kept, and the words of the sentence cut out.
    const [one] = FollowUp.parse("#2 wont-fix, real bug but we won't fix it on this branch").attributions;
    expect(one!.label).toBe('wont-fix');
    expect(one!.reason).toBe("real bug but we won't fix it on this branch");
  });

  test('the label written by its own name is the one taken out, wherever it sits', () => {
    const [after] = FollowUp.parse("#2 we won't fix it here, wont-fix").attributions;
    expect(after!.reason).toBe("we won't fix it here");
    const [synonym] = FollowUp.parse('#3 is deliberate, done on purpose for the retry').attributions;
    expect(synonym!.label).toBe('intentional');
    expect(synonym!.reason).toBe('done on purpose for the retry');
  });

  test('two labels are still two, however many times each is said', () => {
    expect(() => FollowUp.parse('#3 is intentional, deliberate, but out of scope')).toThrow(
      /intentional and out-of-scope/,
    );
  });

  test('an ordinary word with a dot in it is not a citation', () => {
    const [one] = FollowUp.parse('#3 is intentional, we handle it upstream.').attributions;
    expect(one!.citations).toEqual([]);
    expect(one!.reason).toBe('we handle it upstream');
  });
});

describe('what each answer is allowed to do', () => {
  const rule = (label: CorrectionLabel) => LABEL_RULES[label];

  test('only a misreading and a convention may kill a finding', () => {
    // The two that concede the defect is real must never become grounds: a
    // refuter that accepts "deprioritised" learns to stop mentioning known bugs.
    expect(CORRECTION_LABELS.filter((label) => rule(label).grounds)).toEqual(['incorrect', 'intentional']);
  });

  test('the two that concede the defect suppress reporting and nothing else', () => {
    expect(CORRECTION_LABELS.filter((label) => rule(label).silences)).toEqual(['wont-fix', 'out-of-scope']);
    expect(rule('wont-fix').grounds).toBe(false);
    expect(rule('out-of-scope').grounds).toBe(false);
  });

  test('a claim about code carries to the repository; a claim about this change does not', () => {
    expect(rule('incorrect').reach).toBe('repo');
    expect(rule('intentional').reach).toBe('repo');
    expect(rule('wont-fix').reach).toBe('branch');
    expect(rule('out-of-scope').reach).toBe('branch');
  });

  test('the two that dispute the finding teach; the three that concede it do not', () => {
    // What is promoted is the reason, not the ruling, and both of these were
    // made to supply one. A label that agrees the defect is real teaches
    // nothing: the review should go on finding it.
    expect(CORRECTION_LABELS.filter((label) => rule(label).teaches)).toEqual(['incorrect', 'intentional']);
    expect(CORRECTION_LABELS.filter((label) => rule(label).teaches)).toEqual(
      CORRECTION_LABELS.filter((label) => rule(label).grounds),
    );
  });

  test('agreement is a label, and it changes no later review', () => {
    expect(rule('confirmed').grounds).toBe(false);
    expect(rule('confirmed').silences).toBe(false);
    expect(rule('confirmed').teaches).toBe(false);
  });
});

describe('one ruling', () => {
  const ruling = (over: Partial<Parameters<typeof Correction.of>[0]> = {}) =>
    Correction.of({
      label: 'intentional',
      finding: finding(),
      reason: 'we validate at the edge',
      citations: ['src/dto.ts:1'],
      review: 'review-1',
      target: '/code/app',
      branch: 'feat/total',
      by: 'ada',
      at: '2026-10-22T09:00:00.000Z',
      ...over,
    });

  test('is keyed to the finding it is about', () => {
    expect(ruling().fingerprint).toBe(finding().id);
  });

  test('a ruling about code holds on every branch', () => {
    expect(ruling({ label: 'intentional' }).appliesTo('other')).toBe(true);
    expect(ruling({ label: 'incorrect' }).appliesTo('other')).toBe(true);
  });

  test('a ruling about this change holds only where it was said', () => {
    expect(ruling({ label: 'wont-fix' }).appliesTo('feat/total')).toBe(true);
    expect(ruling({ label: 'wont-fix' }).appliesTo('main')).toBe(false);
    expect(ruling({ label: 'out-of-scope' }).appliesTo(null)).toBe(false);
  });

  test('says what it will do, in a sentence a person can disagree with', () => {
    expect(ruling({ label: 'intentional' }).effect()).toContain('refute pass');
    expect(ruling({ label: 'wont-fix' }).effect()).toContain('still held to be a real defect');
  });

  test('round-trips through the ledger exactly', () => {
    const json = JSON.stringify(ruling().toJSON());
    expect(Correction.parse(json, 'test').toJSON()).toEqual(ruling().toJSON());
  });

  test('a ruling from a later build says so rather than reading as malformed', () => {
    const json = JSON.stringify({ ...ruling().toJSON(), version: 9 });
    expect(() => Correction.parse(json, 'test')).toThrow(/version 9/);
  });
});

describe('the ledger', () => {
  test('one file per repository, keyed as reviews and memories are', () => {
    const dir = tempDir();
    const ledger = new Corrections(dir);
    expect(ledger.fileFor('/code/app')).toMatch(/app-[0-9a-f]{8}\.jsonl$/);
    expect(ledger.fileFor('/code/app')).not.toBe(ledger.fileFor('/code/other'));
  });

  test('another repository\'s rulings are not read as this one\'s', () => {
    const ledger = new Corrections(tempDir());
    ledger.record(
      Correction.of({
        label: 'intentional',
        finding: finding(),
        reason: 'house style',
        review: 'r1',
        target: '/code/other',
        branch: 'main',
        by: 'ada',
      }),
    );
    expect(ledger.all('/code/app')).toEqual([]);
  });

  test('ruling again on a finding is how someone changes their mind', () => {
    const ledger = new Corrections(tempDir());
    const of = (label: CorrectionLabel, at: string) =>
      Correction.of({
        label,
        finding: finding(),
        reason: 'because',
        citations: ['src/cart.ts'],
        review: 'r1',
        target: '/code/app',
        branch: 'main',
        by: 'ada',
        at,
      });
    ledger.record(of('intentional', '2026-10-01T00:00:00.000Z'));
    ledger.record(of('incorrect', '2026-10-02T00:00:00.000Z'));

    // Both kept — what someone said before is a fact about this repository —
    // and only the later one is in force.
    expect(ledger.all('/code/app')).toHaveLength(2);
    expect(ledger.inForce('/code/app', 'main').map((one) => one.label)).toEqual(['incorrect']);
    expect(ledger.forFinding('/code/app', 'main', finding().id)?.label).toBe('incorrect');
  });

  test('a branch-scoped ruling is out of force on another branch', () => {
    const ledger = new Corrections(tempDir());
    ledger.record(
      Correction.of({
        label: 'out-of-scope',
        finding: finding(),
        review: 'r1',
        target: '/code/app',
        branch: 'feat/total',
        by: 'ada',
      }),
    );
    expect(ledger.inForce('/code/app', 'feat/total')).toHaveLength(1);
    expect(ledger.inForce('/code/app', 'main')).toHaveLength(0);
  });

  test('a line it cannot read throws, naming the line', () => {
    // Skipping it would drop a ruling silently, which looks exactly like one
    // that was never made.
    const dir = tempDir();
    const ledger = new Corrections(dir);
    ledger.record(
      Correction.of({ label: 'confirmed', finding: finding(), review: 'r1', target: '/code/app', branch: 'main', by: 'ada' }),
    );
    appendFileSync(ledger.fileFor('/code/app'), '{"version":1,"label":"nope"}\n');
    expect(() => ledger.all('/code/app')).toThrow(/:2/);
  });
});

describe('what a ruling does to the next review', () => {
  const ruling = (over: Partial<Parameters<typeof Correction.of>[0]> = {}) =>
    Correction.of({
      label: 'wont-fix',
      finding: finding(),
      reason: 'next sprint, it is behind a flag',
      review: 'review-1',
      target: '/code/app',
      branch: 'feat/total',
      by: 'ada',
      at: '2026-10-22T09:00:00.000Z',
      ...over,
    });

  const set = () => new FindingSet([finding(), finding({ category: 'performance' })]);
  const apply = (...corrections: Correction[]) => CorrectionSet.of(corrections).applyTo(set());

  test('a finding someone deprioritised is not reported again, and is still accounted for', () => {
    const after = apply(ruling());
    expect(after.size).toBe(1);
    expect([...after][0]!.category).toBe('performance');
    expect(after.suppressed).toHaveLength(1);
    expect(after.suppressed[0]!.ground).toBe('answered');
  });

  test('the suppressed line says whose answer it was, and what they said', () => {
    // A finding that vanishes between the review and the report cannot be told
    // from one that was never written — least of all by the person who asked
    // for it to stop being raised.
    expect(apply(ruling()).suppressed[0]!.reason).toBe(
      'ada ruled it wont-fix on 2026-10-22: "next sprint, it is behind a flag"',
    );
  });

  test('out-of-scope silences the same way', () => {
    expect(apply(ruling({ label: 'out-of-scope' })).size).toBe(1);
  });

  test('the two grounds leave the finding in the review', () => {
    // Not timidity: the ruling says a claim about the code was wrong, and the
    // code may since have made it true. The pass that can check that is the
    // refuter, which is what these two labels feed.
    expect(apply(ruling({ label: 'incorrect' })).size).toBe(2);
    expect(apply(ruling({ label: 'intentional' })).size).toBe(2);
    expect(apply(ruling({ label: 'incorrect' })).suppressed).toHaveLength(0);
  });

  test('agreement takes nothing out', () => {
    expect(apply(ruling({ label: 'confirmed' })).size).toBe(2);
  });

  test('only the two grounds answer a refute pass', () => {
    const grounds = (label: CorrectionLabel) =>
      CorrectionSet.of([ruling({ label })]).grounds(finding().id) !== undefined;
    expect(grounds('incorrect')).toBe(true);
    expect(grounds('intentional')).toBe(true);
    expect(grounds('wont-fix')).toBe(false);
    expect(grounds('out-of-scope')).toBe(false);
    expect(grounds('confirmed')).toBe(false);
  });

  test('a ruling about another finding leaves this one alone', () => {
    expect(apply(ruling({ finding: finding({ category: 'performance' }) })).size).toBe(1);
    expect(apply(ruling({ finding: finding({ path: 'src/other.ts' }) })).size).toBe(2);
  });

  test('the later of two rulings on one finding is the one that counts', () => {
    const after = apply(
      ruling({ label: 'wont-fix', at: '2026-10-22T09:00:00.000Z' }),
      ruling({ label: 'confirmed', at: '2026-10-23T09:00:00.000Z' }),
    );
    expect(after.size).toBe(2);
  });

  test('nobody having ruled, and nobody being able to be asked, both report everything', () => {
    // The direction matters. A ledger that cannot be read leaves the set
    // empty, and an empty set silences nothing — so the review comes out
    // noisier than it should be, never quieter.
    expect(CorrectionSet.empty().applyTo(set()).size).toBe(2);
    expect(CorrectionSet.empty().grounds(finding().id)).toBeUndefined();
  });

  test('the same defect in other words is the same finding, and the ruling still holds', () => {
    // The test this has been waiting for since the refute stage was built.
    // Anything can filter an exact duplicate; the fingerprint is the anchor
    // and the category, so a reworded finding about the same code — moved down
    // the file, re-rated, re-titled — is the finding that was already answered.
    // Shifted by a line added above the function, not inside it: the anchor
    // widens upward when its own line says too little, so `return sum;` still
    // carries `let sum = 0;` with it and reads the same in both files.
    const shifted = ['// a new header comment', ...FILE.split('\n')].join('\n');
    const reworded = Finding.from(
      reported({
        title: 'price can be undefined before the multiplication',
        body: 'Entirely different words for the same defect.',
        severity: 'medium',
        confidence: 0.4,
        line: 4,
        evidence: [{ path: PATH, line: 4, snippet: '  return sum;' }],
      }),
      new StaticFiles({ [PATH]: shifted }),
    );
    expect(reworded.id).toBe(finding().id);

    const after = CorrectionSet.of([ruling()]).applyTo(new FindingSet([reworded]));
    expect(after.size).toBe(0);
    expect(after.suppressed[0]!.finding.title).toBe('price can be undefined before the multiplication');
  });
});

describe('answering a review', () => {
  test('records the ruling against the finding the review numbered', async () => {
    const root = repo();
    const home = tempDir();
    const id = storedReview(root, 'feat/total', home);

    const { code, out } = await followUp('#1 is intentional, we validate at the edge src/dto.ts:1', root, home);
    expect(code).toBe(0);

    const recorded = new Corrections(join(home, 'corrections')).all(root);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.label).toBe('intentional');
    expect(recorded[0]!.fingerprint).toBe(finding().id);
    expect(recorded[0]!.review).toBe(id);
    expect(recorded[0]!.branch).toBe('feat/total');
    expect(recorded[0]!.citations).toEqual(['src/dto.ts:1']);

    // Echoed back, because a number is only as good as the finding it hit.
    expect(out).toContain('Missing null guard on item.price');
    expect(out).toContain(finding().id);
  });

  test('the ruling is written where a later run reads it', async () => {
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    await followUp('#2 wont fix', root, home);
    expect(new Corrections(join(home, 'corrections')).forFinding(root, 'feat/total', finding({ severity: 'low', line: 2 }).id)?.label).toBe(
      'wont-fix',
    );
  });

  test('"incorrect" without a reason is refused', async () => {
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    await expect(followUp('#1 is incorrect', root, home)).rejects.toThrow(/reason and a citation/);
  });

  test('"incorrect" without a citation is refused', async () => {
    // The one input that can silence a real finding carries what the finding
    // carried: the code it rests on.
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    await expect(followUp('#1 is incorrect, you misread it', root, home)).rejects.toThrow(/the code that says otherwise/);
  });

  test('conceding the defect needs nothing', async () => {
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    expect((await followUp('#1 is out of scope', root, home)).code).toBe(0);
  });

  test('a citation that is not in the repository is refused', async () => {
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    await expect(followUp('#1 is incorrect, see src/nowhere.ts:3', root, home)).rejects.toThrow(/not in this repository/);
  });

  test('a word with a slash in it is prose, not a citation, where none is needed', async () => {
    // "client/server" looks like a path to the parser. Under a label that
    // needs no citation it is dropped, rather than refusing the whole ruling.
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    const { code } = await followUp('#1 wont fix, blocked on the client/server split', root, home);
    expect(code).toBe(0);
    const recorded = new Corrections(join(home, 'corrections')).all(root);
    expect(recorded[0]!.citations).toEqual([]);
  });

  test('a citation outside the repository is refused', async () => {
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    await expect(followUp('#1 is incorrect, see ../../etc/passwd', root, home)).rejects.toThrow(/outside the repository/);
  });

  test('a message is recorded whole or not at all', async () => {
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    await expect(followUp('#1 is out of scope. #2 is incorrect', root, home)).rejects.toThrow();
    expect(new Corrections(join(home, 'corrections')).all(root)).toEqual([]);
  });

  test('a number the review never printed is refused, with the count', async () => {
    const root = repo();
    const home = tempDir();
    storedReview(root, 'feat/total', home);
    await expect(followUp('#9 is intentional, house style', root, home)).rejects.toThrow(/printed 2 findings/);
  });

  test('with no stored review there is nothing to correct', async () => {
    const root = repo();
    const home = tempDir();
    await expect(followUp('#1 is intentional, house style', root, home)).rejects.toThrow(/Run a review first/);
  });

  test('another branch\'s review does not renumber this message', async () => {
    // The last review of *this* branch, because that is the output on screen.
    const root = repo();
    const home = tempDir();
    storedReview(root, 'main', home);
    await expect(followUp('#1 is intentional, house style', root, home)).rejects.toThrow(/No stored review of feat\/total.*--review <id>/);
  });

  test('a review can be named rather than inferred', async () => {
    const root = repo();
    const home = tempDir();
    const id = storedReview(root, 'main', home);
    expect((await followUp('#1 is confirmed', root, home, { review: id })).code).toBe(0);
    expect(new Corrections(join(home, 'corrections')).all(root)[0]!.review).toBe(id);
  });
});
