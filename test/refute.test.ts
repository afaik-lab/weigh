// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { RefuteBrief, RefuteOutcome, Refuter, RulingSet } from '../src/refute.js';
import { Ceilings } from '../src/ceilings.js';
import { FindingSet, StaticFiles, type RefuteOutput, type ReportedFinding, type Ruling } from '../src/findings.js';
import { Correction, CorrectionSet, type CorrectionLabel } from '../src/corrections/index.js';
import type { ReviewContext } from '../src/context.js';
import type { RepoProfile } from '../src/profile.js';

const PATH = 'src/total.ts';
const FILE = [
  'export function total(items: Item[]): number {',
  '  let sum = 0;',
  '  for (const item of items) {',
  '    sum += item.price * item.qty;',
  '  }',
  '  return sum;',
  '}',
].join('\n');

const files = new StaticFiles({ [PATH]: FILE });

function reported(over: Partial<ReportedFinding> = {}): ReportedFinding {
  return {
    severity: 'high',
    category: 'correctness',
    title: 'Integer overflow on large quantities',
    body: 'price * qty can exceed Number.MAX_SAFE_INTEGER.',
    path: PATH,
    line: 4,
    evidence: [{ path: PATH, line: 4, snippet: 'sum += item.price * item.qty;' }],
    confidence: 0.8,
    suggestion: 'Clamp qty before multiplying.',
    ...over,
  };
}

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
      root: '/repo',
      target: '/repo',
      branch: 'feat/total',
      base: 'main',
      baseSha: 'abcdef1234567890',
      headSha: '1234567890abcdef',
      mergeBase: 'abcdef1234567890',
      uncommitted: false,
      ...over,
    },
    workspace: { mode: 'in-place', reason: 'clean tree', submodules: [] },
    profile,
    files: [],
    diff: '--- src/total.ts ---\n+    sum += item.price * item.qty;',
    totals: { files: 1, additions: 1, deletions: 0 },
    estimate: { chars: 0, approxTokens: 0, filesOmitted: 0 },
  };
}

function brief(findings: ReportedFinding[], over: Partial<ReviewContext['repo']> = {}): RefuteBrief {
  return new RefuteBrief(FindingSet.from(findings, files), context(over));
}

describe('how the refuter is told to rule', () => {
  const instructions = brief([reported()]).instructions();

  test('it is told it is checking a review, not writing one', () => {
    // The whole value of the pass is that it is not the party that wrote the
    // findings. An instruction to "review more sceptically" would be.
    expect(instructions).toContain('checking a code review that has already been written');
    expect(instructions).toContain('You are not reviewing the change');
  });

  test('keep is the default, and the reason is given', () => {
    expect(instructions).toContain('Default to keep');
    expect(instructions).toContain('a kill has to be justified and a keep does not');
  });

  test('the three grounds are named and closed', () => {
    expect(instructions).toContain('exactly three grounds');
    for (const ground of ['- code:', '- convention:', '- corrected:']) {
      expect(instructions).toContain(ground);
    }
    expect(instructions).toContain('Nothing else is a ground');
  });

  test('doubt is ruled out by name', () => {
    // Left implicit, this is the ground a refuter reaches for every time, and
    // it is the one that drops real findings.
    expect(instructions).toContain('"I am not convinced" is not a ground');
  });

  test('so is a defect someone already chose not to fix', () => {
    expect(instructions).toContain('chose not to fix it" is not a ground');
    expect(instructions).toContain('stop mentioning known bugs');
  });

  test('confidence sets the bar rather than being re-litigated', () => {
    // Taken as accurate. It decides how much the refuter needs, not whether
    // the reviewer was entitled to it.
    expect(instructions).toContain('0.8 and above');
    expect(instructions).toContain('below 0.5');
  });

  test('it is told to re-read rather than trust the quoted snippet', () => {
    expect(instructions).toContain('Open the file with Read');
    expect(instructions).toContain('chosen by the party you are');
  });

  test('a stale snippet is a reason to look, not a kill', () => {
    expect(instructions).toContain('line numbers drift');
  });

  test('the fingerprint is the key, and must be copied', () => {
    expect(instructions).toContain('copy that');
    expect(instructions).toContain('exactly');
  });

  test('paths are anchored to the repository root', () => {
    expect(instructions).toContain('Repository root: /repo');
  });
});

describe('what the refuter is handed', () => {
  test('every finding arrives under its own fingerprint, on its own line', () => {
    const set = FindingSet.from([reported(), reported({ category: 'performance' })], files);
    const rendered = new RefuteBrief(set, context()).render();
    for (const finding of set) expect(rendered).toContain(`## ${finding.id}`);
  });

  test('severity, category, confidence and location come with it', () => {
    const rendered = brief([reported()]).render();
    expect(rendered).toContain('high · correctness · confidence 0.80');
    expect(rendered).toContain('src/total.ts:4');
  });

  test('the evidence the claim rests on is quoted', () => {
    const rendered = brief([reported()]).render();
    expect(rendered).toContain('src/total.ts:4  sum += item.price * item.qty;');
  });

  test('the suggested fix is withheld', () => {
    // The patch is the reviewer's reasoning at its most persuasive, and this
    // pass exists to be unpersuaded. Evidence is what a claim rests on; a
    // suggestion is what follows from already believing it.
    expect(brief([reported()]).render()).not.toContain('Clamp qty before multiplying');
  });

  test('the diff is withheld too — the refuter reads the files instead', () => {
    expect(brief([reported()]).render()).not.toContain('# Diff');
  });

  test('the repository profile is the same one the review was given', () => {
    const rendered = brief([reported()]).render();
    expect(rendered).toContain('Languages: typescript');
    expect(rendered).toContain('Conventions: TypeScript strict mode');
  });

  test('findings arrive most serious first', () => {
    const rendered = brief([reported({ severity: 'nit', line: 2 }), reported({ severity: 'critical' })]).render();
    expect(rendered.indexOf('critical ·')).toBeLessThan(rendered.indexOf('nit ·'));
  });

  test('on a follow-up review, it is told the findings are only the new ones', () => {
    const narrowed = new RefuteBrief(FindingSet.from([reported()], files), {
      ...context(),
      since: { review: 'run-1', sha: 'feedface12345678' },
    }).render();
    expect(narrowed).toContain('follow-up to an earlier review at feedface');
    expect(narrowed).toContain('Only the findings it reported for the first time are here.');
    expect(brief([reported()]).render()).not.toContain('follow-up');
  });

  test('the tree the line numbers refer to is named', () => {
    expect(brief([reported()]).render()).toContain('main (abcdef12) → 12345678');
    expect(brief([reported()], { uncommitted: true }).render()).toContain('working tree as it stands, against main');
  });

  test('one finding is not "1 findings"', () => {
    expect(brief([reported()]).render()).toContain('1 finding, most serious first');
  });

  test("a human's ruling is printed under the finding it is about, in their words", () => {
    // The `corrected` ground is only ever as good as this block: the pass is
    // told the ground applies where a ruling is printed and nowhere else.
    const set = FindingSet.from([reported()], files);
    const [only] = [...set];
    const corrections = CorrectionSet.of([
      Correction.of({
        label: 'intentional',
        finding: only!,
        reason: 'qty is validated at the edge',
        citations: ['src/dto.ts:12'],
        review: '2026-10-22T09-00-00-000Z-aaaa',
        target: '/repo',
        branch: 'feat/total',
        by: 'tester',
        // Pinned: the printed line carries the date, and `at` defaults to now.
        at: '2026-10-22T09:05:00.000Z',
      }),
    ]);
    const rendered = new RefuteBrief(set, context(), corrections).render();
    expect(rendered).toContain('A human has already ruled on this finding:');
    expect(rendered).toContain('tester ruled it intentional on 2026-10-22');
    expect(rendered).toContain('qty is validated at the edge');
    expect(rendered).toContain('they pointed at: src/dto.ts:12');
  });

  test('a ruling that is not a ground is not shown to it at all', () => {
    const set = FindingSet.from([reported()], files);
    const [only] = [...set];
    const corrections = CorrectionSet.of([
      Correction.of({
        label: 'wont-fix',
        finding: only!,
        reason: 'next sprint',
        citations: [],
        review: '2026-10-22T09-00-00-000Z-aaaa',
        target: '/repo',
        branch: 'feat/total',
        by: 'tester',
      }),
    ]);
    // It never reaches a brief in practice — a silenced finding is out of the
    // review before the pass is briefed — and if it did, printing it would
    // hand the pass the one argument the taxonomy refuses it.
    expect(new RefuteBrief(set, context(), corrections).render()).not.toContain('already ruled');
  });

  test('a review nobody has answered says nothing about rulings', () => {
    expect(brief([reported()]).render()).not.toContain('already ruled');
  });
});

describe('joining rulings to the findings they are about', () => {
  const set = FindingSet.from([reported(), reported({ category: 'performance' })], files);
  const [first, second] = [...set];

  const ruling = (over: Partial<Ruling> & { fingerprint: string }): Ruling => ({
    decision: 'drop',
    ground: 'code',
    reason: 'The guard is two lines above.',
    ...over,
  });
  const output = (...rulings: Ruling[]): RefuteOutput => ({ rulings });

  test('a ruling on a finding that exists is kept, and findable by that finding', () => {
    const matched = RulingSet.match(output(ruling({ fingerprint: first!.id })), set);
    expect(matched.size).toBe(1);
    expect(matched.for(first!)?.decision).toBe('drop');
  });

  test('a finding nobody ruled on has no ruling, which is a keep', () => {
    const matched = RulingSet.match(output(ruling({ fingerprint: first!.id })), set);
    expect(matched.for(second!)).toBeUndefined();
  });

  test('a ruling naming a fingerprint no finding carries is dropped, and counted', () => {
    // A model that paraphrases the key instead of copying it produces a pass
    // that looks like it worked and ruled on nothing. This is the number that
    // tells those two apart.
    const matched = RulingSet.match(output(ruling({ fingerprint: 'not-a-fingerprint' })), set);
    expect(matched.size).toBe(0);
    expect(matched.unmatched).toBe(1);
  });

  test('one bad fingerprint does not cost the rulings that were good', () => {
    const matched = RulingSet.match(
      output(ruling({ fingerprint: 'invented' }), ruling({ fingerprint: first!.id })),
      set,
    );
    expect(matched.size).toBe(1);
    expect(matched.unmatched).toBe(1);
  });

  test('a finding ruled on twice the same way keeps the first ruling', () => {
    const matched = RulingSet.match(
      output(
        ruling({ fingerprint: first!.id, reason: 'first' }),
        ruling({ fingerprint: first!.id, reason: 'second' }),
      ),
      set,
    );
    expect(matched.for(first!)?.reason).toBe('first');
  });

  test('a keep beats a kill when the pass contradicts itself, in either order', () => {
    // Contradicting itself is the model saying it is not sure, and unsure is
    // exactly what keep is for.
    const keep = ruling({ fingerprint: first!.id, decision: 'keep', ground: null, reason: null });
    const kill = ruling({ fingerprint: first!.id });

    expect(RulingSet.match(output(keep, kill), set).for(first!)?.decision).toBe('keep');
    expect(RulingSet.match(output(kill, keep), set).for(first!)?.decision).toBe('keep');
  });

  test('nothing parseable came back, so nothing was ruled', () => {
    const matched = RulingSet.match(undefined, set);
    expect(matched.size).toBe(0);
    expect(matched.unmatched).toBe(0);
  });
});

describe('a pass with nothing to rule on', () => {
  const config = {
    model: 'claude-sonnet-5',
    effort: 'high',
    maxSteps: 60,
    maxCost: 1.0,
  } as any;

  test('an empty review is not a model call', async () => {
    // The common case on a sound change. Paying a second call to confirm that
    // a list of nothing contains nothing is the easiest waste here to avoid —
    // and this test would need credentials if the short circuit were missing.
    const result = await new Refuter(config).refute(new FindingSet(), context());
    expect(result.rulings.size).toBe(0);
    expect(result.durationMs).toBe(0);
    expect(result.model).toBe('claude-sonnet-5');
  });

  test('it spent nothing, and says so rather than being silent about it', () => {
    // Zero rather than absent: the caller adds this to the review's total, and
    // a missing figure there would read as "cost unreported" for the whole run.
    return new Refuter(config).refute(new FindingSet(), context()).then((result) => {
      expect(result.usage.totalTokens).toBe(0);
      expect(result.usage.modelCalls).toBe(0);
      expect(result.usage.cost).toBeUndefined();
    });
  });
});

describe('carrying what was killed', () => {
  const set = FindingSet.from([reported(), reported({ category: 'performance' })], files);
  const [first, second] = [...set];

  const kill = (fingerprint: string, over: Partial<Ruling> = {}): Ruling => ({
    fingerprint,
    decision: 'drop',
    ground: 'code',
    reason: 'The guard is two lines above.',
    ...over,
  });
  const apply = (...rulings: Ruling[]) => RulingSet.match({ rulings }, set).applyTo(set);
  const ruled = (label: CorrectionLabel, fingerprint: string) =>
    CorrectionSet.of([
      Correction.of({
        label,
        finding: [...set].find((f) => f.id === fingerprint)!,
        reason: 'price arrives as a numeric string and Number() is the house conversion',
        citations: ['src/total.ts:4'],
        review: '2026-10-22T09-00-00-000Z-aaaa',
        target: '/repo',
        branch: 'feat/total',
        by: 'tester',
      }),
    ]);
  const applyRuled = (corrections: CorrectionSet, ...rulings: Ruling[]) =>
    RulingSet.match({ rulings }, set).applyTo(set, corrections);

  test('rulings matched against a subset cannot touch the rest of the set', () => {
    // A continuation refutes only its new findings, then applies the rulings
    // to the whole review. A kill naming a carried finding must do nothing.
    const subset = new FindingSet([second!]);
    const after = RulingSet.match({ rulings: [kill(first!.id), kill(second!.id)] }, subset).applyTo(set);
    expect([...after].map((f) => f.id)).toEqual([first!.id]);
    expect(after.suppressed.map((s) => s.finding.id)).toEqual([second!.id]);
  });

  test('a killed finding leaves the survivors and is kept beside them', () => {
    const after = apply(kill(first!.id));
    expect(after.size).toBe(1);
    expect([...after][0]!.id).toBe(second!.id);
    expect(after.suppressed).toHaveLength(1);
    expect(after.suppressed[0]!.finding.id).toBe(first!.id);
  });

  test('the ground and the reason travel with it', () => {
    // Without these the collapsed report can say a finding went missing and
    // nothing about why, which is barely better than it vanishing.
    const [suppression] = apply(kill(first!.id)).suppressed;
    expect(suppression!.ground).toBe('code');
    expect(suppression!.reason).toBe('The guard is two lines above.');
  });

  test('a keep changes nothing', () => {
    const after = apply(kill(first!.id, { decision: 'keep', ground: null, reason: null }));
    expect(after.size).toBe(2);
    expect(after.suppressed).toHaveLength(0);
  });

  test('a finding nobody ruled on survives', () => {
    expect(apply().size).toBe(2);
  });

  test('a kill that named no ground is not a kill', () => {
    // The instructions say a kill carries what kills it. One that does not is
    // the model failing to justify itself, and the answer to that is the
    // finding, not its absence.
    const after = apply(kill(first!.id, { ground: null }));
    expect(after.size).toBe(2);
    expect(after.suppressed).toHaveLength(0);
  });

  test('a kill on a ground nothing can check is not a kill', () => {
    // `corrected` asserts a human already ruled on this fingerprint. Nothing
    // records such a ruling and the brief prints none, so the claim cites a
    // thing that does not exist — and the rule this pass rests on is that a
    // kill points at something outside the finding.
    const after = apply(kill(first!.id, { ground: 'corrected' }));
    expect(after.size).toBe(2);
    expect(after.suppressed).toHaveLength(0);
  });

  test('a kill on corrected holds when a human did rule on that finding', () => {
    // The whole point of the fingerprint: the ruling was made against a finding
    // from an earlier review, and this is how the pass knows it is the same one.
    const after = applyRuled(ruled('intentional', first!.id), kill(first!.id, { ground: 'corrected' }));
    expect(after.size).toBe(1);
    expect(after.suppressed[0]!.ground).toBe('corrected');
  });

  test('a ruling about another finding does not carry', () => {
    const after = applyRuled(ruled('intentional', second!.id), kill(first!.id, { ground: 'corrected' }));
    expect(after.size).toBe(2);
  });

  test('a wont-fix is not a ground, however the pass phrases it', () => {
    // The expensive mistake this design exists to refuse: a real defect
    // someone deprioritised, read back as a reason to stop reporting it.
    for (const label of ['wont-fix', 'out-of-scope', 'confirmed'] as CorrectionLabel[]) {
      const after = applyRuled(ruled(label, first!.id), kill(first!.id, { ground: 'corrected' }));
      expect(after.size).toBe(2);
      expect(after.suppressed).toHaveLength(0);
    }
  });

  test('the grounds that can be checked still kill', () => {
    expect(apply(kill(first!.id, { ground: 'code' })).size).toBe(1);
    expect(apply(kill(first!.id, { ground: 'convention' })).size).toBe(1);
  });

  test('a kill with a ground but no reason still counts', () => {
    const after = apply(kill(first!.id, { reason: null }));
    expect(after.size).toBe(1);
    expect(after.suppressed[0]!.reason).toBeUndefined();
  });

  test('suppressions survive the operations that rebuild the set', () => {
    // Every one of these returns a new FindingSet. One that forgot the
    // suppressions would report an honest count of survivors and silently
    // lose the account of what is missing.
    const after = apply(kill(first!.id));
    expect(after.deduped().suppressed).toHaveLength(1);
    // A floor nothing falls below, so the only suppression is the kill.
    expect(after.atLeastConfident(0.5).suppressed).toHaveLength(1);
  });

  test('size and isEmpty count survivors, not the dead', () => {
    const after = apply(kill(first!.id), kill(second!.id));
    expect(after.size).toBe(0);
    expect(after.isEmpty).toBe(true);
    expect(after.suppressed).toHaveLength(2);
  });

  test('a second pass adds to the account rather than replacing it', () => {
    const once = apply(kill(first!.id));
    const twice = RulingSet.match({ rulings: [kill(second!.id)] }, once).applyTo(once);
    expect(twice.suppressed).toHaveLength(2);
    expect(twice.size).toBe(0);
  });
});

describe('whether the pass actually finished', () => {
  const ceilings = new Ceilings(60, 1.0);
  const rulings = [{ fingerprint: 'a1b2c3d4e5f60718', decision: 'keep', ground: null, reason: null }];

  test('a pass that ruled is a pass that finished', () => {
    const outcome = RefuteOutcome.of(ceilings, {
      subtype: 'success',
      structured_output: { rulings },
    });
    expect(outcome.completed).toBe(true);
    expect(outcome.output?.rulings).toHaveLength(1);
  });

  test('a pass that argued with nothing also finished', () => {
    // This is the case every failure below is mistaken for. A refuter that
    // read everything and kept everything did its job; the report must not
    // say the same thing about it as about a call that never ran.
    const outcome = RefuteOutcome.of(ceilings, { subtype: 'success', structured_output: { rulings: [] } });
    expect(outcome.completed).toBe(true);
    expect(outcome.output?.rulings).toEqual([]);
  });

  test('nothing came back through the channel, so the pass failed', () => {
    const outcome = RefuteOutcome.of(ceilings, { subtype: 'success' });
    expect(outcome.completed).toBe(false);
    expect(outcome.output).toBeUndefined();
    expect(outcome.stopped?.detail).toContain('nothing matching the ruling schema');
  });

  test('something came back that is not a set of rulings', () => {
    const outcome = RefuteOutcome.of(ceilings, { subtype: 'success', structured_output: { findings: [] } });
    expect(outcome.completed).toBe(false);
  });

  test('a ceiling is reported as the ceiling it was', () => {
    expect(RefuteOutcome.of(ceilings, { subtype: 'error_max_turns' }).stopped?.reason).toBe('steps');
    expect(RefuteOutcome.of(ceilings, { subtype: 'error_max_budget_usd' }).stopped?.reason).toBe('cost');
  });

  test('a call that produced no result at all', () => {
    expect(RefuteOutcome.of(ceilings, undefined).completed).toBe(false);
  });

  test('a throw is caught and named, not raised', () => {
    // The review behind this pass is already finished. Losing it because the
    // optional second opinion broke would throw away work already done.
    const outcome = RefuteOutcome.threw(ceilings, new Error('socket hang up'));
    expect(outcome.completed).toBe(false);
    expect(outcome.stopped?.reason).toBe('error');
    expect(outcome.stopped?.detail).toContain('socket hang up');
  });

  test('a throw that was a ceiling is still a ceiling', () => {
    expect(RefuteOutcome.threw(ceilings, new Error('Exceeded maximum budget')).stopped?.reason).toBe('cost');
  });
});

describe('a pass that failed drops nothing', () => {
  const set = FindingSet.from([reported(), reported({ category: 'performance' })], files);

  test('every finding survives, and none is recorded as suppressed', () => {
    // The failure mode this whole task exists for: a broken second call that
    // looks exactly like a clean review.
    const outcome = RefuteOutcome.threw(new Ceilings(60, 1.0), new Error('socket hang up'));
    const after = RulingSet.match(outcome.output, set).applyTo(set);
    expect(after.size).toBe(2);
    expect(after.suppressed).toHaveLength(0);
  });
});

describe('what the second call is allowed to spend', () => {
  test('what is left of the ceiling, not a second helping of it', () => {
    // `--max-cost 1` has to mean a review costs at most a dollar. A review is
    // two calls when this pass runs, and giving the second one the whole
    // ceiling again lets a flag that says one dollar spend two.
    expect(Refuter.remainingBudget(1.0, 0.09)).toBeCloseTo(0.91, 10);
  });

  test('a review that spent the lot leaves nothing, not a negative budget', () => {
    expect(Refuter.remainingBudget(1.0, 1.4)).toBe(0);
  });

  test('an unpriced review subtracts nothing', () => {
    // A run on a subscription reports no cost because nothing was metered.
    // Reading "unknown" as "all of it" would leave no budget for a call that
    // is not being billed in the first place.
    expect(Refuter.remainingBudget(1.0, undefined)).toBe(1.0);
  });
});
