// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import type { ReviewContext } from '../src/context.js';
import { Correction, CorrectionSet, type CorrectionLabel } from '../src/corrections/index.js';
import {
  Finding,
  FindingSet,
  StaticFiles,
  Suppression,
  Verdict,
  type ReportedFinding,
} from '../src/findings.js';
import type { RepoProfile } from '../src/profile.js';
import { ReviewRecord, StoredReview } from '../src/record/index.js';
import { Continuation, NewFindingBar, OutcomeSet, type ReportedOutcome } from '../src/reconcile/index.js';
import { CoverageLedger, type ReviewResult } from '../src/reviewer.js';
import { Spend } from '../src/usage.js';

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
    suggestion: 'Use Number(i.price), or keep prices as numbers at the boundary.',
    ...over,
  };
}

const finding = (over: Partial<ReportedFinding> = {}) =>
  Finding.from(reported(over), new StaticFiles({ [PATH]: FILE }));

/** The same line, edited. A finding anchored here is a different finding. */
const MOVED = FILE.replace('i.qty;', 'item.qty;');
const movedFinding = (over: Partial<ReportedFinding> = {}) =>
  Finding.from(reported(over), new StaticFiles({ [PATH]: MOVED }));

const profile: RepoProfile = {
  languages: ['javascript'],
  packageManager: 'bun',
  testFramework: null,
  testConvention: '*.test.js',
  scripts: {},
  conventions: [],
  sources: ['package.json'],
};

function context(over: Partial<ReviewContext['repo']> = {}): ReviewContext {
  return {
    repo: {
      root: '/workspace',
      target: '/code/app',
      branch: 'feat/total',
      base: 'main',
      baseSha: 'abcdef1234567890',
      headSha: '1234567890abcdef',
      mergeBase: 'aaaaaaaaaaaaaaaa',
      uncommitted: false,
      ...over,
    },
    workspace: { mode: 'in-place', reason: 'clean tree', submodules: [] },
    profile,
    files: [],
    diff: '',
    totals: { files: 1, additions: 1, deletions: 1 },
    estimate: { chars: 0, approxTokens: 0, filesOmitted: 0 },
  };
}

function result(findings: FindingSet, over: Partial<ReviewResult> = {}): ReviewResult {
  return {
    findings,
    summary: 'One problem in the total.',
    verdict: Verdict.from(undefined, findings),
    coverage: new CoverageLedger([PATH]),
    nudges: 0,
    usage: Spend.none(),
    durationMs: 1,
    model: 'claude-sonnet-5',
    effort: 'high',
    channel: 'structured',
    ...over,
  };
}

/** A stored review, through the serialisation a real one goes through. */
function stored(
  findings: Finding[],
  repo: Partial<ReviewContext['repo']> = {},
  over: Partial<ReviewResult> = {},
  id = 'run-1',
): StoredReview {
  const record = new ReviewRecord(
    id,
    context(repo),
    result(new FindingSet(findings), over),
    new Date('2026-10-18T09:00:00.000Z'),
  );
  return StoredReview.parse(JSON.stringify(record.toJSON()));
}

const continuing = () => Continuation.from(stored([finding()]), context())!;

describe('what makes a review a continuation', () => {
  test('the last review of this branch, against the same comparison', () => {
    const it = Continuation.from(stored([finding()]), context());
    expect(it).toBeDefined();
    expect(it!.prior.id).toBe('run-1');
    expect(it!.findings.map((f) => f.id)).toEqual([finding().id]);
  });

  test('no prior review is a fresh review', () => {
    expect(Continuation.from(undefined, context())).toBeUndefined();
  });

  test("another branch's findings are about another change", () => {
    expect(Continuation.from(stored([finding()], { branch: 'feat/other' }), context())).toBeUndefined();
  });

  test('a detached HEAD has no branch to be a continuation of', () => {
    expect(Continuation.from(stored([finding()], { branch: null }), context({ branch: null }))).toBeUndefined();
  });

  test('a review that stopped on its ceilings is not a baseline', () => {
    // It never finished forming the list, so a finding missing from it means
    // nothing at all.
    const prior = stored([finding()], {}, { stopped: { reason: 'cost', detail: 'It hit the ceiling.' } });
    expect(Continuation.from(prior, context())).toBeUndefined();
  });

  test('a review of the working tree has no commit to have been reviewed', () => {
    expect(Continuation.from(stored([finding()], { uncommitted: true }), context())).toBeUndefined();
  });

  test('a merge base that did not move forward changes the comparison itself', () => {
    // Code the last review read may now count as the base's, and "gone from
    // the diff" is not "fixed".
    const older = stored([finding()], { mergeBase: 'bbbbbbbbbbbbbbbb' });
    expect(Continuation.from(older, context())).toBeUndefined();
    expect(Continuation.from(older, context(), () => false)).toBeUndefined();
    expect(Continuation.refusal(older, context(), () => false)).toBe(
      'was against main at merge base bbbbbbbb, and this run\'s merge base aaaaaaaa on main does not come after it',
    );
  });

  test('a merge base that moved forward is the same change, with the base merged in', () => {
    // The branch it was stacked on merged, and it was retargeted to where that
    // one went: another base by name, a later point on the same history.
    const stacked = stored([finding()], { base: 'origin/stacked', mergeBase: 'bbbbbbbbbbbbbbbb' });
    const forward = (ancestor: string, descendant: string) =>
      ancestor === 'bbbbbbbbbbbbbbbb' && descendant === 'aaaaaaaaaaaaaaaa';
    expect(Continuation.refusal(stacked, context(), forward)).toBeUndefined();
    const it = Continuation.from(stacked, context(), forward)!;
    expect(it.prior.id).toBe('run-1');
    // Not "the same base", which it no longer is.
    expect(it.render(context())).toContain('against origin/stacked at merge base bbbbbbbb, which the base has moved on from');
    expect(continuing().render(context())).toContain('against the same base');
  });

  test("the base's name alone does not change the comparison", () => {
    expect(Continuation.from(stored([finding()], { base: 'origin/main' }), context())).toBeDefined();
  });

  test('says why it refuses, for a run that has to explain a fresh review', () => {
    const stoppedEarly = stored([finding()], {}, { stopped: { reason: 'cost', detail: 'It hit the ceiling.' } });
    expect(Continuation.refusal(stoppedEarly, context())).toBe('stopped early on cost, so it never finished its findings');
    expect(Continuation.refusal(stored([finding()], { uncommitted: true }), context())).toContain('working tree');
    expect(Continuation.refusal(stored([finding()]), context())).toBeUndefined();
  });

  test('a predecessor that found nothing is still a baseline, with nothing to rule on', () => {
    // It says which commit was read. Without it, every run after a clean
    // review went back over the whole branch.
    const it = Continuation.from(stored([]), context());
    expect(it).toBeDefined();
    expect(it!.rulesOn).toBe(false);
  });
});

describe('which earlier review a run continues', () => {
  const stopped = { stopped: { reason: 'cost' as const, detail: 'It hit the ceiling.' } };

  test('the newest one, when it can be a baseline', () => {
    const it = Continuation.latest([stored([finding()], {}, {}, 'run-2'), stored([], {}, {}, 'run-1')], context());
    expect(it!.prior.id).toBe('run-2');
  });

  test('walks back past the ones that cannot, to the newest that can', () => {
    // The chain that sent every review of a branch over all of it: an
    // --uncommitted run, then a fresh one that stopped on its ceiling, with a
    // complete review of an earlier commit behind both.
    const it = Continuation.latest(
      [
        stored([], {}, stopped, 'run-3'),
        stored([finding()], { uncommitted: true }, {}, 'run-2'),
        stored([finding()], {}, {}, 'run-1'),
      ],
      context(),
    );
    expect(it!.prior.id).toBe('run-1');
    expect(it!.findings.map((f) => f.id)).toEqual([finding().id]);
  });

  test('none that can be a baseline is a fresh review', () => {
    expect(Continuation.latest([], context())).toBeUndefined();
    expect(
      Continuation.latest([stored([], {}, stopped, 'run-2'), stored([], { mergeBase: 'bbbbbbbbbbbbbbbb' }, {}, 'run-1')], context()),
    ).toBeUndefined();
  });
});

describe('a continuation with nothing to rule on', () => {
  const clean = () => Continuation.from(stored([]), context())!;

  test('hands the review nothing to rule on', () => {
    expect(clean().render(narrowed([{ path: PATH }]))).toBe('');
  });

  test('shown only the changes since, it asks for regressions and no rulings', () => {
    const text = clean().instructions(narrowed([{ path: PATH }]));
    expect(text).toContain('that review reported no findings');
    expect(text).toContain('Report a new finding only when it is a regression');
    expect(text).not.toContain('outcomes');
    expect(text).not.toContain('superseded');
  });

  test('shown the whole branch, it is a fresh review and adds nothing', () => {
    expect(clean().instructions(context())).toBe('');
  });
});

describe('what the review is handed', () => {
  test('each finding under the fingerprint it has to copy back', () => {
    const brief = continuing().render(context());
    expect(brief).toContain(`## ${finding().id}`);
    expect(brief).toContain(`${PATH}:3`);
    expect(brief).toContain('high · correctness · confidence 0.90');
    expect(brief).toContain('Evidence it cited:');
  });

  test('including the fix it proposed, unlike the refute brief', () => {
    // Different question: a refuter is deciding whether to believe the claim,
    // this review is deciding whether the change answered it.
    expect(continuing().render(context())).toContain('Fix it proposed: Use Number(i.price)');
  });

  test('the instructions name every ruling it may give', () => {
    const instructions = continuing().instructions(context());
    for (const status of ['open', 'superseded', 'fixed', 'unverified', 'outcomes']) {
      expect(instructions).toContain(status);
    }
    expect(instructions).toContain('Do not report them again as findings');
  });
});

/** A context holding only what changed since the last review, over these files. */
function narrowed(files: Array<{ path: string; previousPath?: string }>): ReviewContext {
  return {
    ...context(),
    since: { review: 'run-1', sha: '1234567890abcdef' },
    files: files.map((f) => ({
      path: f.path,
      previousPath: f.previousPath ?? null,
      status: f.previousPath ? 'renamed' : 'modified',
      additions: 1,
      deletions: 1,
      binary: false,
      inlined: true,
    })),
  };
}

/** A finding in a file of its own, citing evidence wherever it is told to. */
const OTHER = 'other.js';
const OTHER_FILE = 'export const rate = parseFloat(input);\n';
const elsewhere = (evidencePath = OTHER) =>
  Finding.from(
    reported({
      path: OTHER,
      line: 1,
      title: 'parseFloat accepts trailing garbage',
      evidence: [
        evidencePath === OTHER
          ? { path: OTHER, line: 1, snippet: 'export const rate = parseFloat(input);' }
          : { path: evidencePath, line: 3, snippet: '  for (const i of items) sum += parseInt(i.price) * i.qty;' },
      ],
    }),
    new StaticFiles({ [PATH]: FILE, [OTHER]: OTHER_FILE }),
  );

/** The block of the brief under one fingerprint. */
function section(brief: string, id: string): string {
  const start = brief.indexOf(`## ${id}`);
  const next = brief.indexOf('\n## ', start + 1);
  return brief.slice(start, next === -1 ? undefined : next);
}

describe('telling the review which findings the change reached', () => {
  const both = () => Continuation.from(stored([finding(), elsewhere()]), context())!;

  test('each finding is marked touched or not, and the count is given once', () => {
    const brief = both().render(narrowed([{ path: PATH }]));
    expect(section(brief, finding().id)).toContain('Touched by these changes.');
    expect(section(brief, elsewhere().id)).toContain('Not touched since the last review.');
    expect(brief).toContain('1 of them is in files the changes since then touched.');
  });

  test('a finding is touched when a file it cites changed, not only the file it names', () => {
    // The defect is reported in one file and rests on code in another; a
    // change to the second can fix it.
    const cites = elsewhere(PATH);
    const brief = Continuation.from(stored([cites]), context())!.render(narrowed([{ path: PATH }]));
    expect(section(brief, cites.id)).toContain('Touched by these changes.');
  });

  test('a file renamed since is still recognised by the name the finding knows', () => {
    const brief = continuing().render(narrowed([{ path: 'lib/total.js', previousPath: PATH }]));
    expect(section(brief, finding().id)).toContain('Touched by these changes.');
  });

  test('a review shown the whole branch marks nothing', () => {
    // The fallback when the last reviewed commit is gone: every file is in the
    // diff, so "touched" would say nothing.
    const brief = both().render(context());
    expect(brief).not.toContain('Touched by these changes.');
    expect(brief).not.toContain('Not touched since the last review.');
    expect(brief).not.toContain('in files the changes since then touched');
  });

  test('the instructions say how to rule on what the change did not reach', () => {
    const scoped = continuing().instructions(narrowed([{ path: PATH }]));
    expect(scoped).toContain('A finding');
    expect(scoped).toContain('nothing has touched is still there unless something in these changes fixed it');
    // Untouched means open, so it is no longer the case unverified was for.
    expect(scoped).not.toContain('nothing in the');

    const full = continuing().instructions(context());
    expect(full).toContain('change touches the code the finding was about');
    expect(full).not.toContain('Each finding is marked');
  });
});

describe('what a continuation may report as new', () => {
  test('shown only the changes since, it is asked for regressions and nothing else', () => {
    const scoped = continuing().instructions(narrowed([{ path: PATH }]));
    expect(scoped).toContain('It is not a second look at the');
    expect(scoped).toContain('Report a new finding only when it is a regression');
    expect(scoped).toContain('cite that line as');
    expect(scoped).toContain('Do not report problems in code these changes did not touch');
    expect(scoped).toContain('An empty list of new findings is the expected outcome');
    // The line that turned every continuation into a full review.
    expect(scoped).not.toContain('Review the rest of the change exactly as you would otherwise');
  });

  test('the job is named before the rulings, so it overrides what came above', () => {
    const scoped = continuing().instructions(narrowed([{ path: PATH }]));
    expect(scoped.indexOf('narrower job')).toBeLessThan(scoped.indexOf('Rule by reading the code'));
  });

  test('shown the whole branch, it cannot tell new code from old, so it reviews as usual', () => {
    const full = continuing().instructions(context());
    expect(full).toContain('Review the rest of the change exactly as you would otherwise');
    expect(full).not.toContain('regression');
    expect(full).not.toContain('narrower job');
  });
});

describe('re-reviewing a commit for rulings made since', () => {
  const ruled = () =>
    Correction.of({
      label: 'intentional',
      finding: finding(),
      reason: 'prices are integers in cents, validated at the edge',
      review: 'r1',
      target: '/repo',
      branch: 'feature',
      by: 'ricardo',
    });
  const reReview = () => continuing().reReviewing([ruled()]);

  test('only an intentional or incorrect ruling on one of its findings is worth a call', () => {
    const on = (label: CorrectionLabel, over: Partial<ReportedFinding> = {}) =>
      Correction.of({
        label,
        finding: finding(over),
        reason: 'prices are integers in cents, validated at the edge',
        review: 'r1',
        target: '/repo',
        branch: 'feature',
        by: 'ricardo',
      });
    const answerable = (ruling: Correction) => continuing().answerable([ruling]).length;
    expect(answerable(on('intentional'))).toBe(1);
    expect(answerable(on('incorrect'))).toBe(1);
    expect(answerable(on('confirmed'))).toBe(0);
    expect(answerable(on('wont-fix'))).toBe(0);
    expect(answerable(on('intentional', { line: 5, title: 'elsewhere' }))).toBe(0);
  });

  test('a wont-fix or out-of-scope on one of its findings is counted, not weighed', () => {
    const on = (label: CorrectionLabel) =>
      Correction.of({ label, finding: finding(), review: 'r1', target: '/repo', branch: 'feature', by: 'ricardo' });
    expect(continuing().silenced([on('wont-fix'), on('out-of-scope'), on('confirmed')])).toHaveLength(2);
  });

  test('may not call a finding fixed or superseded: the code has not changed', () => {
    // Otherwise a finding nobody ruled on leaves by the back door.
    for (const status of ['fixed', 'superseded'] as const) {
      const set = OutcomeSet.match(
        [
          {
            fingerprint: finding().id,
            status,
            reason: 'reread it',
            evidence: [{ path: PATH, line: 3, snippet: 'sum += parseInt(i.price) * i.qty;' }],
          },
        ],
        reReview(),
        new FindingSet([]),
      );
      const [outcome] = set.reconciliation().outcomes;
      expect(outcome!.status).toBe('open');
      expect(outcome!.reason).toContain(`called ${status} on a re-review, but the code has not changed`);
      expect(set.applyTo(new FindingSet([])).size).toBe(1);
    }
  });

  test('is a mode of its own, and only with rulings to weigh', () => {
    expect(continuing().isReReview).toBe(false);
    expect(reReview().isReReview).toBe(true);
    expect(continuing().reReviewing([]).isReReview).toBe(false);
  });

  test('is told the code has not changed, and that new findings are not expected', () => {
    const text = reReview().instructions(narrowed([]));
    expect(text).toContain('The code has not changed since');
    expect(text).toContain('New findings are not expected');
    expect(text).toContain('Do not report low or nit findings');
    expect(text).toContain('- answered:');
    // It is shown the wont-fix rulings, so it must know those findings are not reported.
    expect(text).toContain('leave it out of the summary and the recommendation');
    expect(text).not.toContain('regression');
  });

  test('is handed the rulings after the findings, with no touched marks', () => {
    const brief = reReview().render(narrowed([]));
    expect(brief.indexOf('# Rulings since the last review')).toBeGreaterThan(brief.indexOf(finding().id));
    expect(brief).toContain('prices are integers in cents, validated at the edge');
    expect(brief).not.toContain('Not touched since the last review');
  });
});

describe('the bar a new finding clears on a re-review', () => {
  const bar = new NewFindingBar(0.8);
  const known = new Set([finding().id]);
  const fresh = (over: Partial<ReportedFinding>) =>
    finding({ category: 'security', line: 4, title: 'unvalidated input', ...over });

  test('a confident medium finding is reported', () => {
    const set = bar.applyTo(new FindingSet([fresh({ severity: 'medium', confidence: 0.85 })]), known);
    expect(set.size).toBe(1);
    expect(set.suppressed).toEqual([]);
  });

  test('one below the floor is held back with its rating', () => {
    const set = bar.applyTo(new FindingSet([fresh({ severity: 'high', confidence: 0.7 })]), known);
    expect(set.size).toBe(0);
    expect(set.suppressed[0]!.ground).toBe('rereview');
    expect(set.suppressed[0]!.reason).toContain('rated 0.70, below the 0.80 re-review floor');
  });

  test('a low or nit finding is held back however sure it is', () => {
    const set = bar.applyTo(
      new FindingSet([fresh({ severity: 'low', confidence: 0.95 }), fresh({ severity: 'nit', line: 5, confidence: 1 })]),
      known,
    );
    expect(set.size).toBe(0);
    expect(set.suppressed.map((s) => s.reason)).toEqual([
      expect.stringContaining('a new low finding on a re-review, rated 0.95'),
      expect.stringContaining('a new nit finding on a re-review, rated 1.00'),
    ]);
  });

  test('a prior finding is not held to it', () => {
    // Judged when it was first reported. A re-review rules on it; it does not
    // filter it again.
    const set = bar.applyTo(new FindingSet([finding({ severity: 'low', confidence: 0.3 })]), known);
    expect(set.size).toBe(1);
  });

  test('what an earlier floor withheld stays withheld', () => {
    const withheld = new Suppression(fresh({ line: 6 }), 'confidence', 'below the floor');
    const set = bar.applyTo(new FindingSet([fresh({ severity: 'nit' })], [withheld]), known);
    expect(set.suppressed.map((s) => s.ground)).toEqual(['confidence', 'rereview']);
  });
});

describe('joining the rulings back to the findings', () => {
  const ruling = (over: Partial<ReportedOutcome> = {}): ReportedOutcome => ({
    fingerprint: finding().id,
    status: 'fixed',
    reason: 'line 3 now uses Number()',
    evidence: [{ path: PATH, line: 3, snippet: '  for (const i of items) sum += Number(i.price) * i.qty;' }],
    ...over,
  });

  const match = (rulings: ReportedOutcome[] | undefined, reportedNow: Finding[] = []) =>
    OutcomeSet.match(rulings, continuing(), new FindingSet(reportedNow));

  test('a fix that cites the code that fixed it takes the finding out', () => {
    const set = match([ruling()]);
    expect(set.applyTo(new FindingSet([])).size).toBe(0);
    const [outcome] = set.reconciliation().outcomes;
    expect(outcome!.status).toBe('fixed');
    expect(outcome!.toJSON().evidence).toHaveLength(1);
  });

  test('a fix that cites nothing is not a fix', () => {
    // Otherwise a finding is deleted on the model's word, with nothing anyone
    // can check it against.
    const set = match([ruling({ evidence: [] })]);
    const [outcome] = set.reconciliation().outcomes;
    expect(outcome!.status).toBe('unverified');
    expect(outcome!.reason).toContain('called fixed with nothing cited');
    expect(set.applyTo(new FindingSet([])).size).toBe(1);
  });

  test('a fingerprint nobody ruled on is carried, not resolved', () => {
    const set = match([]);
    expect(set.reconciliation().outcomes[0]!.status).toBe('unverified');
    expect(set.reconciliation().outcomes[0]!.reason).toBe('this review did not rule on it');
    expect(set.applyTo(new FindingSet([])).size).toBe(1);
  });

  test('a run that produced no rulings at all carries everything', () => {
    // A continuation that stopped early, or whose answer had to be recovered
    // from prose. Same reading as a fingerprint left out.
    const set = match(undefined);
    expect(set.applyTo(new FindingSet([])).size).toBe(1);
  });

  test('a finding left open is still reported, in its own words', () => {
    const set = match([ruling({ status: 'open', reason: 'line 3 is unchanged', evidence: [] })]);
    const findings = set.applyTo(new FindingSet([]));
    expect(findings.size).toBe(1);
    expect([...findings][0]!.title).toBe('parseInt() truncates decimal prices');
    expect([...findings][0]!.id).toBe(finding().id);
  });

  test('superseded is matched to the finding that replaced it', () => {
    // Anchored to the edited line, so it is a different fingerprint — which is
    // what "superseded" means. A restatement anchored to identical code would
    // *be* the same finding, title or no title: 2.1 left the wording out of
    // the identity on purpose.
    const restated = movedFinding({ line: 3, title: 'parseInt() still truncates' });
    const set = match([ruling({ status: 'superseded', reason: 'the line moved' })], [restated]);
    const reconciliation = set.reconciliation();
    expect(reconciliation.outcomes[0]!.status).toBe('superseded');
    expect(reconciliation.outcomes[0]!.restatedAs!.id).toBe(restated.id);
    // Already in the report as a new finding, so it is not carried as well.
    expect(set.applyTo(new FindingSet([restated])).size).toBe(1);
    // And not counted as new: the problem is one the last review already made.
    expect(reconciliation.fresh).toEqual([]);
  });

  test('one replacement answers one superseded ruling, not two', () => {
    // Two prior findings in one file and category, one new finding there. The
    // second ruling has nothing left to point at, so it stays in the report.
    const other = finding({ line: 2, title: 'sum starts as an integer' });
    const prior = Continuation.from(stored([finding(), other]), context())!;
    const restated = movedFinding({ line: 3, title: 'parseInt() still truncates' });
    const set = OutcomeSet.match(
      [
        ruling({ status: 'superseded', reason: 'the line moved' }),
        ruling({ fingerprint: other.id, status: 'superseded', reason: 'reworked' }),
      ],
      prior,
      new FindingSet([restated]),
    );
    const statuses = set.reconciliation().outcomes.map((o) => o.status);
    expect(statuses).toEqual(['superseded', 'open']);
    expect(set.applyTo(new FindingSet([restated])).size).toBe(2);
  });

  test('superseded by nothing is simply still open', () => {
    const set = match([ruling({ status: 'superseded', reason: 'the line moved' })]);
    const [outcome] = set.reconciliation().outcomes;
    expect(outcome!.status).toBe('open');
    expect(outcome!.reason).toContain('nothing in this review restates it');
    expect(set.applyTo(new FindingSet([])).size).toBe(1);
  });

  test('a finding this review found first is new', () => {
    const fresh = finding({ category: 'security', line: 4, title: 'unvalidated input' });
    const set = match([ruling()], [fresh]);
    expect(set.reconciliation().fresh.map((f) => f.id)).toEqual([fresh.id]);
  });

  test('a known finding restated anyway is not printed twice', () => {
    const set = match([ruling({ status: 'open', reason: 'still there', evidence: [] })], [finding()]);
    expect(set.applyTo(new FindingSet([finding()])).size).toBe(1);
  });

  test('suppressions survive the merge', () => {
    const withheld = new Suppression(finding({ line: 4 }), 'confidence', 'below the floor');
    const merged = match([]).applyTo(new FindingSet([], [withheld]));
    expect(merged.suppressed).toHaveLength(1);
  });

  describe('answered', () => {
    const ruled = (label: CorrectionLabel) =>
      CorrectionSet.of([
        Correction.of({
          label,
          finding: finding(),
          reason: 'prices are integers in cents, validated at the edge',
          review: 'r1',
          target: '/repo',
          branch: 'feature',
          by: 'ricardo',
        }),
      ]);
    const answering = ruling({ status: 'answered', reason: 'the ruling says prices are integer cents', evidence: [] });

    test('a finding someone ruled intentional is taken out, quoting the ruling', () => {
      const set = OutcomeSet.match([answering], continuing(), new FindingSet([]), ruled('intentional'));
      const findings = set.applyTo(new FindingSet([]));
      expect(findings.size).toBe(0);
      expect(findings.suppressed).toHaveLength(1);
      expect(findings.suppressed[0]!.ground).toBe('answered');
      expect(findings.suppressed[0]!.reason).toContain('ruled it intentional');
      expect(set.reconciliation().outcomes[0]!.status).toBe('answered');
    });

    test('so is one someone ruled incorrect', () => {
      const set = OutcomeSet.match([answering], continuing(), new FindingSet([]), ruled('incorrect'));
      expect(set.applyTo(new FindingSet([])).size).toBe(0);
    });

    test('a finding nobody ruled on cannot be answered', () => {
      // The model may say a ruling settles a finding. It may not invent one.
      const set = match([answering]);
      const [outcome] = set.reconciliation().outcomes;
      expect(outcome!.status).toBe('open');
      expect(outcome!.reason).toContain('nobody ruled it intentional or incorrect');
      expect(set.applyTo(new FindingSet([])).size).toBe(1);
    });

    test('a ruling that is not a ground does not answer it', () => {
      // A wont-fix concedes the finding is real. It needs no judgement,
      // but it is no reason to call the finding answered.
      const set = OutcomeSet.match([answering], continuing(), new FindingSet([]), ruled('wont-fix'));
      expect(set.reconciliation().outcomes[0]!.status).toBe('open');
    });

    test('an answered finding reported again anyway stays out', () => {
      const set = OutcomeSet.match([answering], continuing(), new FindingSet([finding()]), ruled('intentional'));
      expect(set.applyTo(new FindingSet([finding()])).size).toBe(0);
    });

    test('and stops compelling the recommendation', () => {
      const set = OutcomeSet.match([answering], continuing(), new FindingSet([]), ruled('intentional'));
      expect(Verdict.from('approve', set.applyTo(new FindingSet([]))).level).toBe('approve');
    });
  });

  test('a carried finding still compels the recommendation', () => {
    // The whole reason this class exists. The prompt told the model not to
    // restate what it was handed, so an unresolved critical finding is absent
    // from what it reported — and the verdict is computed from the merged set,
    // not from that.
    const critical = Finding.from(reported({ severity: 'critical' }), new StaticFiles({ [PATH]: FILE }));
    const set = OutcomeSet.match(undefined, Continuation.from(stored([critical]), context())!, new FindingSet([]));
    const findings = set.applyTo(new FindingSet([]));
    expect(Verdict.from('approve', findings).level).toBe('block');
    expect(Verdict.from('approve', new FindingSet([])).level).toBe('approve');
  });
});
