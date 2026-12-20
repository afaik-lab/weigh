// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import {
  Finding,
  FindingSet,
  StaticFiles,
  Suppression,
  Verdict,
  type ReportedFinding,
  type Severity,
} from '../src/findings.js';
import { Outcome, Reconciliation } from '../src/reconcile/index.js';
import {
  Palette,
  ReconciledView,
  ReviewRenderer,
  ReviewView,
  ellipsise,
  packSegments,
  wrap,
  type RunFooter,
} from '../src/format/index.js';

const PATH = 'src/total.ts';
const FILE = ['export function total(items: Item[]): number {', '  let sum = 0;', '  return sum;', '}'].join('\n');

function reported(over: Partial<ReportedFinding> = {}): ReportedFinding {
  return {
    severity: 'high',
    category: 'correctness',
    title: 'Integer overflow on large quantities',
    body: 'price times qty can exceed Number.MAX_SAFE_INTEGER, and the result is silently wrong rather than an error the caller can see.',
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

const footer: RunFooter = {
  coverage: 'read 1 of 1 changed files',
  coverageRatio: 1,
  model: 'claude-sonnet-5',
  channel: 'structured',
  effort: 'high',
  modelCalls: 3,
  inputTokens: 1000,
  outputTokens: 200,
  cachedTokens: 0,
  cost: 0.01,
  durationMs: 4000,
  base: 'main',
  baseSha: 'abcdef1234567890',
  head: 'working tree',
};

const plain = (columns = 80) => new ReviewRenderer(Palette.plain(), columns);
const groups = (...findings: Finding[]) => new FindingSet(findings).bySeverity();
const verdictOf = (...findings: Finding[]) => Verdict.from(undefined, new FindingSet(findings));

/**
 * `review()` over a view built from its parts, the way a record would supply them.
 *
 * A live reconciliation goes through its stored shape, which is all a printed
 * report ever has of one.
 */
function draw(
  renderer: ReviewRenderer,
  summary: string,
  grouped: Map<Severity, Finding[]>,
  verdict: Verdict,
  facts: RunFooter,
  suppressed: readonly Suppression[] = [],
  reconciled?: Reconciliation,
) {
  const findings = [...grouped.values()].flat();
  const view = new ReviewView(
    summary,
    findings,
    verdict,
    facts,
    suppressed,
    reconciled && ReconciledView.of(reconciled.toJSON(), findings),
  );
  return renderer.review(view);
}

/** `review()` with the verdict the findings themselves imply. */
function render(renderer: ReviewRenderer, summary: string, findings: Finding[], over: Partial<RunFooter> = {}) {
  return draw(renderer, summary, groups(...findings), verdictOf(...findings), { ...footer, ...over });
}

describe('colour, and when to use it', () => {
  test('a TTY gets colour', () => {
    expect(Palette.for({ isTTY: true }, {}).bold('x')).toContain('[1m');
  });

  test('a pipe does not', () => {
    expect(Palette.for({ isTTY: false }, {}).bold('x')).toBe('x');
  });

  test('NO_COLOR wins over a TTY, whatever its value', () => {
    // The convention is presence, not truthiness: NO_COLOR= counts.
    expect(Palette.for({ isTTY: true }, { NO_COLOR: '' }).bold('x')).toBe('x');
  });

  test('FORCE_COLOR wins over a pipe, so `| less -R` keeps its colour', () => {
    expect(Palette.for({ isTTY: false }, { FORCE_COLOR: '1' }).bold('x')).toContain('[1m');
  });

  test('FORCE_COLOR=0 is not a request for colour', () => {
    expect(Palette.for({ isTTY: false }, { FORCE_COLOR: '0' }).bold('x')).toBe('x');
  });

  test('severity is the colour, so the two cannot disagree', () => {
    const p = Palette.for({ isTTY: true }, {});
    expect(p.severity('critical', 'x')).not.toBe(p.severity('nit', 'x'));
  });
});

describe('wrapping', () => {
  test('breaks on the last word that fits', () => {
    expect(wrap('one two three four', 9)).toEqual(['one two', 'three', 'four']);
  });

  test('a word wider than the column is left whole rather than cut', () => {
    // A 40-character identifier is still the identifier it names.
    expect(wrap('see averyveryverylongidentifierindeed now', 10)).toEqual([
      'see',
      'averyveryverylongidentifierindeed',
      'now',
    ]);
  });

  test('paragraph breaks survive, single newlines do not', () => {
    expect(wrap('one\ntwo\n\nthree', 40)).toEqual(['one two', '', 'three']);
  });

  test('nothing in, nothing out', () => {
    expect(wrap('   ', 40)).toEqual([]);
  });
});

describe('packing a footer row', () => {
  test('breaks on the separator, so no fact is split down the middle', () => {
    expect(packSegments(['3 call(s)', '75,027 in', '2,171 out', '$0.0089'], 24)).toEqual([
      '3 call(s) · 75,027 in ·',
      '2,171 out · $0.0089',
    ]);
  });

  test('a segment wider than the column gets its own line rather than a break', () => {
    expect(packSegments(['short', 'a-very-long-single-segment-indeed'], 10)).toEqual([
      'short ·',
      'a-very-long-single-segment-indeed',
    ]);
  });
});

describe('trimming to fit', () => {
  test('a title loses its end', () => {
    expect(ellipsise('Coverage credits a failed read', 12)).toBe('Coverage cr…');
  });

  test('a path loses its start, because the tail is what identifies it', () => {
    expect(ellipsise('src/tools/file-read.ts:34', 16, 'tail')).toBe('…file-read.ts:34');
  });

  test('what already fits is left alone', () => {
    expect(ellipsise('short', 20)).toBe('short');
  });
});

describe('the recommendation', () => {
  test('leads the report, so it is not buried in prose', () => {
    const out = render(plain(), 'Summary.', [finding()]);
    expect(out.split('\n')[0]).toContain('BLOCK');
  });

  test('nothing to fix reads as an approval, not an empty section', () => {
    const out = render(plain(), '', []);
    expect(out.split('\n')[0]).toContain('APPROVE');
    expect(out.split('\n')[0]).toContain('nothing to fix');
  });

  test('the banner counts what the recommendation rests on', () => {
    const out = render(plain(), '', [finding(), finding({ severity: 'nit', title: 'Naming' })]);
    expect(out.split('\n')[0]).toContain('1 high, 1 nit');
  });

  test('a recommendation its own findings contradict is raised, and said so', () => {
    // Nobody can act on "approve" printed above a high-severity finding.
    const set = new FindingSet([finding()]);
    const verdict = Verdict.from('approve', set);
    const out = draw(plain(), '', set.bySeverity(), verdict, footer);
    expect(out).toContain('BLOCK');
    expect(out).toContain('raised from "approve"');
  });

  test('a recommendation harsher than the findings is left alone', () => {
    // The model may know something the severities do not carry.
    const set = new FindingSet([finding({ severity: 'nit', title: 'Naming' })]);
    const out = draw(plain(), '', set.bySeverity(), Verdict.from('block', set), footer);
    expect(out).toContain('BLOCK');
    expect(out).not.toContain('raised from');
  });
});

describe('the headline and the index', () => {
  test('the first finding is lifted out of the summary prose', () => {
    const out = render(plain(), 'Some prose that buries the point.', [finding()]);
    const headline = out.split('\n').find((l) => l.includes('▸'));
    expect(headline).toContain('#1');
    expect(headline).toContain('Integer overflow on large quantities');
  });

  test('one finding needs no index: the headline already named it', () => {
    const out = render(plain(), '', [finding()]);
    expect(out.split('Integer overflow').length - 1).toBe(2);
  });

  test('more than one gets an index, in the order the detail follows', () => {
    const out = render(plain(), '', [
      finding({ severity: 'nit', title: 'Naming is inconsistent' }),
      finding({ severity: 'critical', title: 'Secret in the log line' }),
    ]);
    const index = out.split('\n').filter((l) => /^\s*\d\s+(critical|nit)\s/.test(l));
    expect(index).toHaveLength(2);
    // Most severe first, and the numbering runs with it.
    expect(index[0]).toContain('critical');
    expect(index[0]).toContain('Secret in the log line');
    expect(index[1]).toContain('nit');
  });

  test('the index is headed, so its columns need no explaining', () => {
    const out = render(plain(), '', [finding(), finding({ severity: 'nit', title: 'Naming' })]);
    expect(out).toContain('severity');
    expect(out).toContain('location');
  });

  test('a long path keeps the end that identifies it', () => {
    const out = render(plain(60), '', [
      finding({ path: 'packages/server/src/infrastructure/persistence/repository.ts', line: 412 }),
      finding({ severity: 'nit', title: 'Naming' }),
    ]);
    expect(out).toContain('repository.ts:412');
  });
});

describe('a recommendation reached without reading', () => {
  test('is qualified, because an approval is the answer that ends the conversation', () => {
    const out = draw(plain(), '', groups(), verdictOf(), {
      ...footer,
      coverage: 'read 0 of 11 changed files',
      coverageRatio: 0,
    });
    expect(out).toContain('APPROVE');
    expect(out).toContain('thin ground for a recommendation');
  });

  test('a review that read its changes is not second-guessed', () => {
    expect(render(plain(), '', [])).not.toContain('thin ground');
  });
});

describe('rendering a review', () => {
  test('an empty review says so rather than showing an empty section', () => {
    const out = render(plain(), 'Nothing to report.', []);
    expect(out).toContain('Nothing to report.');
    expect(out).toContain('No findings.');
  });

  test('a finding carries its location, claim, evidence, fix and identity', () => {
    const out = render(plain(), 'One problem.', [finding({ suggestion: 'add a guard' })]);
    expect(out).toContain('src/total.ts:3');
    expect(out).toContain('Integer overflow on large quantities');
    expect(out).toContain('│   return sum;');
    expect(out).toContain('fix  add a guard');
    // The fingerprint is the finding's name across runs; showing it is the
    // only way anyone notices when it moves.
    expect(out).toContain(finding().id);
  });

  test('the body is wrapped, not left to the terminal', () => {
    const out = render(plain(60), '', [finding()]);
    const body = out.split('\n').filter((l) => l.includes('MAX_SAFE_INTEGER'));
    expect(body).toHaveLength(1);
    expect(body[0]!.length).toBeLessThanOrEqual(60);
  });

  test('a continued line leaves room for the separator it ends with', () => {
    // The width check used to run before " ·" was appended, so a break landing
    // on the boundary put the line two columns over — invisible until a
    // shorter model name changed where the breaks fell.
    for (const width of [20, 24, 30, 40]) {
      for (const line of packSegments(['alpha', 'bravo', 'charlie', 'delta'], width)) {
        expect(line.length).toBeLessThanOrEqual(width);
      }
    }
  });

  test('every line fits the terminal, however narrow', () => {
    for (const columns of [40, 60, 100, 200]) {
      const out = render(plain(columns), 'A summary that runs on for a while and must fold.', [finding()]);
      const widest = Math.max(...out.split('\n').map((l) => l.length));
      expect(widest).toBeLessThanOrEqual(Math.max(48, Math.min(96, columns)));
    }
  });

  test('severity groups are headed and counted', () => {
    const out = render(plain(), '', [finding(), finding({ line: 2, title: 'Another' })]);
    expect(out).toContain('── high ');
    expect(out).toContain('2 findings');
  });

  test('findings are numbered across groups, not within them', () => {
    // "#3" has to mean one thing, so the counter cannot restart per severity.
    const out = render(plain(), '', [finding(), finding({ severity: 'nit', title: 'Naming' })]);
    expect(out).toContain(' 1  src/total.ts');
    expect(out).toContain(' 2  src/total.ts');
  });

  test('the footer says when a review was salvaged rather than reported', () => {
    // A review recovered from prose came off a run that ended early. It is
    // worth reading differently from one the model reported deliberately.
    expect(render(plain(), '', [])).toContain('via the review schema');
    expect(render(plain(), '', [], { channel: 'recovered' })).toContain('via recovered prose');
  });

  test('an unfinished run does not claim there is nothing to fix', () => {
    // "nothing to fix" is a claim about the code. A run that stopped early has
    // not earned it.
    const stopped = Verdict.stopped(FindingSet.from([], new StaticFiles({})));
    const out = draw(plain(), 'cut short', groups(), stopped, { ...footer, stopped: 'it ran out of budget.' });

    expect(out).toContain('INCOMPLETE');
    expect(out).toContain('nothing reported');
    expect(out).not.toContain('nothing to fix');
    expect(out).toContain('it ran out of budget.');
  });

  test('effort sits beside the model that spent it', () => {
    // A cost or a depth of reading only means something against the effort
    // it was given.
    expect(render(plain(), '', [])).toContain('claude-sonnet-5 · high effort');
  });

  // On a subscription login nothing is billed per run, so a bare dollar
  // figure would read as money spent.
  test('says the cost is priced at API rates', () => {
    expect(render(plain(), '', [])).toContain('$0.0100 at API prices');
  });

  test('an unreported cost is absent, not $0.0000', () => {
    const { cost, ...withoutCost } = footer;
    expect(draw(plain(), '', groups(), verdictOf(), withoutCost)).toContain('cost unreported');
  });
});

describe('what a second pass took out', () => {
  const killed = new Suppression(
    finding({ title: 'Unvalidated input reaches the query' }),
    'code',
    'The router validates every handler before dispatch.',
  );

  const withSuppressed = (suppressed: Suppression[], over: Partial<RunFooter> = {}) =>
    draw(plain(), 'Summary.', groups(finding()), verdictOf(finding()), { ...footer, ...over }, suppressed);

  test('the dropped finding is shown, not merely counted', () => {
    // A finding that vanishes between the review and the report is
    // indistinguishable from one that was never written.
    const out = withSuppressed([killed]);
    expect(out).toContain('suppressed');
    expect(out).toContain('Unvalidated input reaches the query');
  });

  test('with the ground and the line to check it against', () => {
    const out = withSuppressed([killed]);
    expect(out).toContain('code');
    expect(out).toContain('The router validates every handler before dispatch.');
  });

  test('and its fingerprint, which is how anyone argues with the kill', () => {
    expect(withSuppressed([killed])).toContain(killed.finding.id);
  });

  test('a long reason wraps inside the measure', () => {
    // packSegments only breaks between segments, so a reason longer than the
    // measure used to hang over the right margin with its separator dangling.
    const wordy = new Suppression(
      finding(),
      'code',
      'src/reviewer.ts:57 already guards the zero case with a ternary on the same line as the ' +
        'division, so the NaN this finding describes is not reachable from any input.',
    );
    const out = draw(plain(88), 'Summary.', new Map(), verdictOf(), footer, [wordy]);
    expect(out).toContain('not reachable from any input');
    for (const line of out.split('\n')) expect(line.length).toBeLessThanOrEqual(88);
  });

  test('a kill with no reason says so rather than showing a gap', () => {
    const bare = new Suppression(finding(), 'convention', undefined);
    expect(withSuppressed([bare])).toContain('No reason given.');
  });

  test('a withheld finding reads as withheld, not as argued away', () => {
    // Two hands take findings out now. The ground on each line is what says
    // which, and the heading can no longer call all of them dropped.
    const low = new Suppression(finding(), 'confidence', 'the reviewer rated it 0.30, below the 0.50 floor');
    const out = withSuppressed([low]);
    expect(out).toContain('1 not reported');
    expect(out).toContain('confidence');
    expect(out).toContain('below the 0.50 floor');
  });

  test('nothing dropped means no section at all', () => {
    expect(withSuppressed([])).not.toContain('suppressed');
  });

  test('the survivors are still rendered in full above it', () => {
    const out = withSuppressed([killed]);
    expect(out.indexOf('Integer overflow')).toBeLessThan(out.indexOf('suppressed'));
  });
});

describe('the footer line about the verdict', () => {
  test('repeats the recommendation the banner opened with', () => {
    const set = new FindingSet([finding()]);
    const out = draw(plain(), '', set.bySeverity(), Verdict.from('block', set), footer);
    expect(out).toMatch(/^verdict\s+BLOCK$/m);
  });
});

describe('the footer line about the confidence floor', () => {
  const withWithheld = (withheld: RunFooter['withheld']) =>
    render(plain(), 'Summary.', [finding()], withheld ? { withheld } : {});

  test('nothing withheld, nothing said', () => {
    // A row reading "0 withheld" on every clean review is noise, and the floor
    // is a number the user set — they know it is there.
    expect(withWithheld(undefined)).not.toContain('withheld');
    expect(withWithheld({ count: 0, floor: 0.5 })).not.toContain('withheld');
  });

  test('says how many fell below, and below what', () => {
    const out = withWithheld({ count: 2, floor: 0.5 });
    expect(out).toContain('2 findings below the 0.50 confidence floor');
    expect(out).toContain('listed above');
  });

  test('one finding is not "1 findings"', () => {
    expect(withWithheld({ count: 1, floor: 0.4 })).toContain('1 finding below');
  });
});

describe('the footer line about what a re-review held back', () => {
  const withHeld = (heldBack: RunFooter['heldBack']) =>
    render(plain(), 'Summary.', [finding()], heldBack ? { heldBack } : {});

  test('nothing held back, nothing said', () => {
    expect(withHeld(undefined)).not.toContain('held back');
    expect(withHeld({ count: 0, floor: 0.8 })).not.toContain('held back');
  });

  test('says how many, and against which bar', () => {
    const out = withHeld({ count: 2, floor: 0.8 });
    expect(out).toMatch(/^held back {2}2 new findings · low, nit, or below 0\.80 · listed above$/m);
    expect(withHeld({ count: 1, floor: 0.8 })).toContain('1 new finding ·');
  });
});

describe('the footer line about the second pass', () => {
  const withRefuted = (refuted: RunFooter['refuted']) =>
    render(plain(), 'Summary.', [finding()], refuted ? { refuted } : {});

  test('no pass ran, so the footer says nothing about one', () => {
    expect(withRefuted(undefined)).not.toContain('refuted');
  });

  test('a pass that dropped something says how much of what', () => {
    expect(withRefuted({ dropped: 2, kept: 7 })).toContain('dropped 2 of 9');
  });

  test('an empty review had nothing to rule on, and no call was made', () => {
    // "kept all 0" reads as a pass that did some work.
    expect(withRefuted({ dropped: 0, kept: 0 })).toContain('nothing to rule on');
  });

  test('a pass that dropped nothing is not the same as no pass', () => {
    // Both leave every finding standing. Only one of them means the findings
    // have been argued with.
    expect(withRefuted({ dropped: 0, kept: 7 })).toContain('kept all 7');
  });

  test('a continuation with nothing new made no call, and says what it left alone', () => {
    const out = withRefuted({ dropped: 0, kept: 0, carried: 2 });
    expect(out).toContain('nothing new to check · 2 from the last review not re-checked');
    expect(out).not.toContain('kept all');
  });

  test("a continuation's count is of what the pass was shown, not of what it carried", () => {
    expect(withRefuted({ dropped: 0, kept: 1, carried: 2 })).toContain(
      'kept all 1 · 2 from the last review not re-checked',
    );
    expect(withRefuted({ dropped: 1, kept: 1, carried: 2 })).toContain('dropped 1 of 2');
  });

  test('a pass that never ran is not reported as one that kept everything', () => {
    const out = withRefuted({ dropped: 0, kept: 7, stopped: 'it was not run — the review itself did not finish.' });
    expect(out).toContain('it was not run');
    expect(out).not.toContain('kept all');
  });

  test('a pass that failed says so, and says nothing was dropped', () => {
    // The failure that looks like success: a broken second call and a clean
    // review read identically without this line.
    const out = withRefuted({ dropped: 0, kept: 7, stopped: 'it failed — socket hang up.' });
    expect(out).toContain('it failed — socket hang up.');
    expect(out).toContain('nothing dropped');
  });
});

describe('a recommendation the second pass undercut', () => {
  test('names the level it came down from, not what the model said', () => {
    const before = new FindingSet([finding({ severity: 'high' })]);
    const verdict = Verdict.from('approve', before).afterRefute(before, new FindingSet());
    const out = draw(plain(), 'Summary.', new Map(), verdict, { ...footer, refuted: { dropped: 1, kept: 0 } });
    expect(out).toContain('APPROVE');
    expect(out).toContain('lowered from "block"');
  });

  test('a verdict can be lowered and still raised, and says both', () => {
    // Lowered from block because the high is gone; still above the model's
    // approve because the medium is not.
    const before = new FindingSet([finding({ severity: 'high' }), finding({ severity: 'medium', line: 2 })]);
    const after = new FindingSet([finding({ severity: 'medium', line: 2 })]);
    const verdict = Verdict.from('approve', before).afterRefute(before, after);
    const out = draw(plain(), 'Summary.', after.bySeverity(), verdict, { ...footer, refuted: { dropped: 1, kept: 1 } });
    expect(out).toContain('NEEDS WORK');
    expect(out).toContain('raised from "approve"');
    expect(out).toContain('lowered from "block"');
  });

  test('the summary is marked as predating the drop', () => {
    // It was written about findings that are no longer in the report, and
    // nothing else on the page says so.
    const out = render(plain(), 'Two problems worth fixing.', [finding()], {
      refuted: { dropped: 2, kept: 1 },
    });
    expect(out).toContain('Written before a second pass removed 2 findings.');
  });

  test('one finding is not "1 findings"', () => {
    const out = render(plain(), 'One problem.', [finding()], { refuted: { dropped: 1, kept: 1 } });
    expect(out).toContain('removed 1 finding.');
  });

  test('a pass that dropped nothing leaves the summary alone', () => {
    const out = render(plain(), 'Summary.', [finding()], { refuted: { dropped: 0, kept: 1 } });
    expect(out).not.toContain('Written before');
  });
});

describe('this review against the last one', () => {
  const since = (outcomes: Outcome[], fresh: Finding[] = []) =>
    new Reconciliation('2026-10-18T09-00-00-000Z-a1b2', '2026-10-18T09:00:00.000Z', outcomes, fresh);

  /** `review()` with a reconciliation attached. */
  const withSince = (reconciliation: Reconciliation, findings: Finding[] = []) =>
    draw(plain(), 
      'A summary.',
      groups(...findings),
      verdictOf(...findings),
      footer,
      [],
      reconciliation,
    );

  test('each outcome carries its status, its location and the reason', () => {
    const out = withSince(since([new Outcome(finding(), 'fixed', 'total.ts is no longer in the tree')]));
    expect(out).toContain('since the last review');
    expect(out).toContain('1 fixed');
    expect(out).toContain('fixed');
    expect(out).toContain(`${PATH}:3`);
    expect(out).toContain('no longer in the tree');
  });

  test('a state name a reader would have to translate is a sentence instead', () => {
    const out = withSince(since([new Outcome(finding(), 'open', 'the code it points at is unchanged')]));
    expect(out).toContain('still open');
  });

  test('a restated finding points at the number this report gave it', () => {
    // The pointer and the index are numbered from the same list, so they
    // cannot disagree about which finding "#1" is.
    const restated = finding({ title: 'still truncating' });
    const out = withSince(
      since([new Outcome(finding(), 'superseded', 'the code it pointed at changed', restated)]),
      [restated],
    );
    expect(out).toContain('superseded');
    expect(out).toContain('→ #1');
  });

  test('an outcome with nothing in this run to point at gets no pointer', () => {
    const out = withSince(since([new Outcome(finding(), 'unverified', 'this run did not open it')]));
    expect(out).toContain('unverified');
    expect(out).not.toContain('→ #');
  });

  test('a clean review before this one still says so', () => {
    // Heading plus nothing reads as a bug, and "the last one found nothing" is
    // the context for everything above being new.
    const out = withSince(since([], [finding()]), [finding()]);
    expect(out).toContain('1 new');
    expect(out).toContain('The last review reported no findings, so every finding above is new.');
  });

  test('no last review, no section', () => {
    expect(render(plain(), 'A summary.', [finding()])).not.toContain('since the last review');
  });

  test('every line fits the terminal, however narrow', () => {
    const outcome = new Outcome(
      finding(),
      'unverified',
      'the code it rested on changed, and this run did not open src/total.ts',
    );
    for (const columns of [40, 60, 100]) {
      const out = draw(plain(columns), 'A summary.', groups(), verdictOf(), footer, [], since([outcome]));
      const widest = Math.max(...out.split('\n').map((l) => l.length));
      expect(widest).toBeLessThanOrEqual(Math.max(48, Math.min(96, columns)));
    }
  });
});
