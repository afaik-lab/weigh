// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import {
  CodeAnchor,
  Suppression,
  Verdict,
  strictJsonSchema,
  Finding,
  FindingSet,
  StaticFiles,
  reportedFindingSchema,
  reviewOutputSchema,
  refuteOutputSchema,
  rulingSchema,
  type FileSource,
  type ReportedFinding,
} from '../src/findings.js';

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
    suggestion: null,
    ...over,
  };
}

const files = (content: string) => new StaticFiles({ [PATH]: content });
const noFiles: FileSource = { read: () => null };

describe('anchoring', () => {
  test('a meaningful line anchors to itself', () => {
    expect(CodeAnchor.at(FILE, 4).text).toBe('sum += item.price * item.qty;');
  });

  test('a line that says nothing widens upward until it does', () => {
    // Anchoring to `}` alone would give every closing brace in the file one
    // identity. It widens by one line here and stops, because that is already
    // enough to tell this brace from the others.
    expect(CodeAnchor.at(FILE, 5).text).toBe('sum += item.price * item.qty; }');
    expect(CodeAnchor.at(FILE, 7).text).toBe('return sum; }');
    expect(CodeAnchor.at(FILE, 5).text).not.toBe(CodeAnchor.at(FILE, 7).text);
  });

  test('formatting is collapsed, so a reformat is not a different anchor', () => {
    const reformatted = FILE.replace('  sum += item.price * item.qty;', '\tsum   +=  item.price * item.qty;');
    expect(CodeAnchor.at(reformatted, 4).text).toBe(CodeAnchor.at(FILE, 4).text);
  });

  test('a line past the end of the file anchors to nothing rather than throwing', () => {
    expect(CodeAnchor.at(FILE, 999).isEmpty).toBe(true);
  });
});

describe('fingerprints', () => {
  test('survive the code moving', () => {
    // One commit on the base branch and every line number shifts. A finding
    // that cannot recognise itself afterwards is reported again forever.
    const shifted = ['// a new header comment', '', FILE].join('\n');
    const before = Finding.from(reported(), files(FILE));
    const after = Finding.from(reported({ line: 6 }), files(shifted));

    expect(CodeAnchor.at(shifted, 6).text).toBe(CodeAnchor.at(FILE, 4).text);
    expect(after.id).toBe(before.id);
    expect(after.isSameAs(before)).toBe(true);
  });

  test('survive the model rewording the same finding', () => {
    const first = Finding.from(reported(), files(FILE));
    const second = Finding.from(
      reported({ title: 'Possible overflow when multiplying price by quantity', confidence: 0.6 }),
      files(FILE),
    );
    expect(second.isSameAs(first)).toBe(true);
  });

  test('change when the code the claim rests on changes', () => {
    const fixed = FILE.replace('sum += item.price * item.qty;', 'sum = safeAdd(sum, item.price * item.qty);');
    const before = Finding.from(reported(), files(FILE));
    const after = Finding.from(reported(), files(fixed));
    expect(after.isSameAs(before)).toBe(false);
  });

  test('separate two kinds of claim about the same code', () => {
    const correctness = Finding.from(reported(), files(FILE));
    const performance = Finding.from(reported({ category: 'performance' }), files(FILE));
    expect(performance.isSameAs(correctness)).toBe(false);
  });

  test('separate the same code in two files', () => {
    const here = Finding.from(reported(), files(FILE));
    const there = Finding.from(reported({ path: 'src/other.ts' }), new StaticFiles({ 'src/other.ts': FILE }));
    expect(there.isSameAs(here)).toBe(false);
  });

  test('a finding citing an unreadable file still gets a stable identity', () => {
    const first = Finding.from(reported({ path: 'deleted.ts' }), noFiles);
    const second = Finding.from(reported({ path: 'deleted.ts' }), noFiles);
    expect(first.isSameAs(second)).toBe(true);
  });

  test('are derived, never taken from the model', () => {
    // reportedFindingSchema is what the model must return; an id it chose
    // would change with its wording, which is what the fingerprint exists to
    // survive.
    expect(Object.keys(reportedFindingSchema.shape)).not.toContain('id');
  });
});

describe('a set of findings', () => {
  const make = (over: Partial<ReportedFinding>) => Finding.from(reported(over), files(FILE));

  test('the same defect reported twice is reported once, at its worst', () => {
    const set = new FindingSet([make({ severity: 'medium', confidence: 0.5 }), make({ severity: 'critical', confidence: 0.4 })]);
    const deduped = set.deduped();
    expect(deduped.size).toBe(1);
    expect(deduped.ranked()[0]!.severity).toBe('critical');
  });

  test('equally severe duplicates keep the more confident wording', () => {
    const set = new FindingSet([make({ confidence: 0.4 }), make({ confidence: 0.9 })]);
    expect(set.deduped().ranked()[0]!.confidence).toBe(0.9);
  });

  test('different findings are left alone', () => {
    expect(new FindingSet([make({}), make({ category: 'performance' })]).deduped().size).toBe(2);
  });

  test('ranking is severity, then confidence, then location', () => {
    const set = new FindingSet([
      make({ severity: 'low', category: 'style' }),
      make({ severity: 'critical', category: 'security' }),
      make({ severity: 'medium', category: 'testing' }),
    ]);
    expect(set.ranked().map((f) => f.severity)).toEqual(['critical', 'medium', 'low']);
  });

  test('a set is immutable — every operation returns a new one', () => {
    const set = new FindingSet([make({ confidence: 0.2 }), make({ category: 'performance', confidence: 0.9 })]);
    const filtered = set.atLeastConfident(0.5);
    expect(filtered.size).toBe(1);
    expect(set.size).toBe(2);
  });

  test('groups by severity for output that leads with what matters', () => {
    const set = new FindingSet([
      make({ severity: 'nit', category: 'style' }),
      make({ severity: 'critical', category: 'security' }),
      make({ severity: 'nit', category: 'maintainability' }),
    ]);
    const groups = set.bySeverity();
    expect([...groups.keys()]).toEqual(['critical', 'nit']);
    expect(groups.get('nit')).toHaveLength(2);
  });

  test('is iterable, and serialises ranked with its identities', () => {
    const set = new FindingSet([make({ severity: 'low', category: 'style' }), make({ severity: 'critical', category: 'security' })]);
    expect([...set]).toHaveLength(2);
    const json = set.toJSON();
    expect(json[0]!.severity).toBe('critical');
    expect(json[0]!.id).toHaveLength(16);
    expect(json[0]!.anchor).toBe('sum += item.price * item.qty;');
  });

  test('an empty set is a valid answer', () => {
    const empty = new FindingSet();
    expect(empty.isEmpty).toBe(true);
    expect(empty.ranked()).toEqual([]);
  });

  test('builds straight from what the model reported', () => {
    const set = FindingSet.from([reported(), reported({ category: 'performance' })], files(FILE));
    expect(set.size).toBe(2);
    expect([...set].every((f) => f.id.length === 16)).toBe(true);
  });
});

describe('the shape the model must return', () => {
  test('accepts a well-formed finding', () => {
    expect(reportedFindingSchema.safeParse(reported()).success).toBe(true);
  });

  test('refuses a severity or category it was not offered', () => {
    expect(reportedFindingSchema.safeParse(reported({ severity: 'blocker' as any })).success).toBe(false);
    expect(reportedFindingSchema.safeParse(reported({ category: 'vibes' as any })).success).toBe(false);
  });

  test('refuses confidence outside 0 to 1', () => {
    expect(reportedFindingSchema.safeParse(reported({ confidence: 1.5 })).success).toBe(false);
  });

  test('requires evidence to be present, even when empty', () => {
    const { evidence, ...without } = reported();
    expect(reportedFindingSchema.safeParse(without).success).toBe(false);
  });

  test('a review with no findings is valid — silence is an answer', () => {
    expect(reviewOutputSchema.safeParse({ findings: [], summary: 'Small, well-tested change.' }).success).toBe(true);
  });
});

describe('the shape a refute pass must return', () => {
  const keep = { fingerprint: 'a1b2c3d4e5f60718', decision: 'keep', ground: null, reason: null };
  const drop = {
    fingerprint: 'a1b2c3d4e5f60718',
    decision: 'drop',
    ground: 'code',
    reason: 'The loop already clamps qty to a safe range two lines above.',
  };

  test('accepts a keep, which carries no justification', () => {
    expect(rulingSchema.safeParse(keep).success).toBe(true);
  });

  test('accepts a kill with a ground and a line to check it against', () => {
    expect(rulingSchema.safeParse(drop).success).toBe(true);
  });

  test('there is no third decision', () => {
    expect(rulingSchema.safeParse({ ...keep, decision: 'unsure' }).success).toBe(false);
  });

  test('doubt is not a ground', () => {
    // The whole point of an enum here. A refuter that may drop what it merely
    // doubts will drop real findings, and silently.
    expect(rulingSchema.safeParse({ ...drop, ground: 'unconvinced' }).success).toBe(false);
  });

  test('wont-fix is not a ground either', () => {
    // A human writing wont-fix has agreed the defect is real. Accepting it
    // here would teach the reviewer to stop mentioning known bugs.
    expect(rulingSchema.safeParse({ ...drop, ground: 'wont-fix' }).success).toBe(false);
  });

  test('a ruling has nowhere to put a finding of its own', () => {
    // The refuter answers by fingerprint and nothing else. A pass that could
    // edit findings would be a second reviewer, needing a third to refute it.
    expect(Object.keys(rulingSchema.shape).sort()).toEqual(['decision', 'fingerprint', 'ground', 'reason']);
  });

  test('parsing stays lenient: a kill missing its ground is still read', () => {
    // Read and then corrected to a keep by the refuter, rather than thrown
    // away here — a parser can only discard the whole batch.
    const parsed = rulingSchema.safeParse({ fingerprint: 'a1b2c3d4e5f60718', decision: 'drop' });
    expect(parsed.success).toBe(true);
  });

  test('a pass that kills nothing is valid', () => {
    expect(refuteOutputSchema.safeParse({ rulings: [] }).success).toBe(true);
  });

  test('on the wire every key is required, and the two optional ones are nullable', () => {
    const json = strictJsonSchema(refuteOutputSchema) as any;
    const item = json.properties.rulings.items;
    expect(item.required.sort()).toEqual(['decision', 'fingerprint', 'ground', 'reason']);
    expect(item.additionalProperties).toBe(false);
    expect(item.properties.reason.type).toEqual(['string', 'null']);
    expect(item.properties.ground.anyOf).toContainEqual({ type: 'null' });
  });
});

describe('normalisation', () => {
  test('collapses whitespace and trims', () => {
    expect(CodeAnchor.normalise('  a\t\tb\n  c  ')).toBe('a b c');
  });

  test('is what makes two spellings of one line one fingerprint', () => {
    const a = CodeAnchor.of('const a = 1;').fingerprint('x.ts', 'style');
    const b = CodeAnchor.of('  const   a = 1;  ').fingerprint('x.ts', 'style');
    expect(a).toBe(b);
  });
});

describe('what the review recommends', () => {
  const set = (...severities: Array<ReportedFinding['severity']>) =>
    new FindingSet(severities.map((severity, i) => Finding.from(reported({ severity, line: i + 1 }), files(FILE))));

  test('no findings is an approval', () => {
    expect(Verdict.from(undefined, set()).level).toBe('approve');
  });

  test('nits and lows do not hold up a change', () => {
    expect(Verdict.from(undefined, set('low', 'nit')).level).toBe('approve');
  });

  test('a medium is work, not a blocker', () => {
    expect(Verdict.from(undefined, set('medium', 'nit')).level).toBe('needs_work');
  });

  test('a high is a blocker: it is behaviour a caller will hit', () => {
    expect(Verdict.from(undefined, set('high')).level).toBe('block');
  });

  test('a critical blocks however small the rest of the review is', () => {
    expect(Verdict.from(undefined, set('nit', 'critical')).level).toBe('block');
  });

  test('the model is taken at its word when its findings allow it', () => {
    const verdict = Verdict.from('needs_work', set('nit'));
    expect(verdict.level).toBe('needs_work');
    expect(verdict.raised).toBe(false);
  });

  test('a verdict softer than its own findings is raised to them', () => {
    // "approve" printed above a critical is not a recommendation anyone can
    // act on, whatever the model meant by it.
    const verdict = Verdict.from('approve', set('critical'));
    expect(verdict.level).toBe('block');
    expect(verdict.reported).toBe('approve');
    expect(verdict.raised).toBe(true);
  });

  test('a missing verdict is derived, not a reason to lose the review', () => {
    const verdict = Verdict.from(undefined, set('medium'));
    expect(verdict.level).toBe('needs_work');
    expect(verdict.reported).toBeUndefined();
    expect(verdict.raised).toBe(false);
  });

  test('needs_work is spelled for a human in the report', () => {
    expect(Verdict.from('needs_work', set()).label).toBe('NEEDS WORK');
    expect(Verdict.from(undefined, set('high')).label).toBe('BLOCK');
  });
});

describe('the schema as a provider must receive it', () => {
  const json = strictJsonSchema(reviewOutputSchema) as any;

  test('every property is required, at every level', () => {
    // Measured: every openai/* model rejects a json_schema whose `required`
    // omits a key, with invalid_json_schema, and the whole request 400s.
    // Anthropic and Google accept it, which is why this went unnoticed.
    const item = json.properties.findings.items;
    expect(json.required.sort()).toEqual(['findings', 'summary', 'verdict']);
    expect(item.required).toContain('suggestion');
    expect(item.properties.evidence.items.required.sort()).toEqual(['line', 'path', 'snippet']);
  });

  test('every object is closed, at every level', () => {
    // zod writes this today, so the helper's line is a no-op — and this test is
    // the reason it stays one. A contract satisfied by coincidence fails the
    // day the coincidence ends, as a 400 that costs the channel silently.
    const item = json.properties.findings.items;
    expect(json.additionalProperties).toBe(false);
    expect(item.additionalProperties).toBe(false);
    expect(item.properties.evidence.items.additionalProperties).toBe(false);
  });

  test('document metadata is not part of the document', () => {
    expect(json.$schema).toBeUndefined();
  });

  test('constraints that carry meaning survive', () => {
    // Stripping these to be safe would trade real validation for portability
    // nobody asked for: measured, every provider tested accepts them.
    const props = json.properties.findings.items.properties;
    expect(props.confidence.maximum).toBe(1);
    expect(props.title.minLength).toBe(1);
  });

  test('what nimbus does not insist on is nullable, not absent', () => {
    expect(json.properties.findings.items.properties.suggestion.type).toEqual(['string', 'null']);
    expect(json.properties.verdict.anyOf).toContainEqual({ type: 'null' });
  });

  test('parsing stays lenient, so a missing key is not a lost review', () => {
    // The wire demands the key; the parser does not. Losing a complete review
    // over an absent `verdict` would be worse than the failure this fixes.
    const parsed = reviewOutputSchema.safeParse({ findings: [], summary: 'Nothing to say.' });
    expect(parsed.success).toBe(true);
  });
});

describe('the confidence floor', () => {
  const set = (...confidences: number[]) =>
    new FindingSet(confidences.map((confidence, i) => Finding.from(reported({ confidence, line: i + 1 }), files(FILE))));

  test('a floor of zero is no floor, and the same set comes back', () => {
    const before = set(0.2, 0.9);
    expect(before.atLeastConfident(0)).toBe(before);
  });

  test('what falls below is withheld, not deleted', () => {
    // The floor is a number someone guessed at, and the only way to tell
    // whether they guessed well is to see what fell below it.
    const after = set(0.3, 0.9).atLeastConfident(0.5);
    expect(after.size).toBe(1);
    expect(after.suppressed).toHaveLength(1);
    expect(after.suppressed[0]!.ground).toBe('confidence');
  });

  test('the reason names both numbers, so the floor can be judged', () => {
    const [withheld] = set(0.3).atLeastConfident(0.5).suppressed;
    expect(withheld!.reason).toBe('the reviewer rated it 0.30, below the 0.50 floor');
  });

  test('a finding exactly at the floor clears it', () => {
    expect(set(0.5).atLeastConfident(0.5).size).toBe(1);
  });

  test('it adds to whatever was already suppressed rather than replacing it', () => {
    const before = new FindingSet(
      [Finding.from(reported({ confidence: 0.3 }), files(FILE))],
      [new Suppression(Finding.from(reported({ line: 2 }), files(FILE)), 'code', 'already dead')],
    );
    const after = before.atLeastConfident(0.5);
    expect(after.suppressed.map((s) => s.ground)).toEqual(['code', 'confidence']);
  });
});

describe('the recommendation after a refute pass', () => {
  const set = (...severities: Array<ReportedFinding['severity']>) =>
    new FindingSet(severities.map((severity, i) => Finding.from(reported({ severity, line: i + 1 }), files(FILE))));

  test('the floor the dropped finding created goes with it', () => {
    // The bug this exists for: BLOCK printed over a report whose only high
    // finding is listed as dropped. It is the one thing a gate acts on, and
    // nothing left in the report supports it.
    const before = set('high', 'nit');
    const verdict = Verdict.from('approve', before).afterRefute(before, set('nit'));
    expect(verdict.level).toBe('approve');
    expect(verdict.loweredFrom).toBe('block');
  });

  test("a reviewer that said block still says block", () => {
    // Where the refuter's authority stops. It rules on findings, has not seen
    // the change, and by its own instructions never formed a view on whether
    // the change should ship — so it can take the findings out from under a
    // recommendation, but it cannot overturn one, and it must never be able
    // to manufacture an approval.
    const before = set('high', 'nit');
    const verdict = Verdict.from('block', before);
    expect(verdict.afterRefute(before, set('nit'))).toBe(verdict);
  });

  test('a level lowered from block can still be above what the model said', () => {
    // Both are true at once, and a boolean `lowered` could not say so: the
    // model said approve, the high that forced block is gone, and the medium
    // that survives still overrules the model.
    const before = set('high', 'medium');
    const verdict = Verdict.from('approve', before).afterRefute(before, set('medium'));
    expect(verdict.level).toBe('needs_work');
    expect(verdict.loweredFrom).toBe('block');
    expect(verdict.raised).toBe(true);
    expect(verdict.toJSON()).toMatchObject({
      level: 'needs_work',
      reported: 'approve',
      raised: true,
      lowered: true,
      loweredFrom: 'block',
    });
  });

  test("the model's own answer is a floor the pass cannot go under", () => {
    // Reported needs_work on [high, low]. Dropping the high leaves a floor of
    // approve, but the reviewer's own answer stands above it.
    const before = set('high', 'low');
    const verdict = Verdict.from('needs_work', before).afterRefute(before, set('low'));
    expect(verdict.level).toBe('needs_work');
    expect(verdict.loweredFrom).toBe('block');
  });

  test('a judgement the findings never compelled survives the pass', () => {
    // The model called a medium dangerous in context and said block. Dropping
    // a nit takes away nothing that answer rested on.
    const before = set('medium', 'nit');
    const verdict = Verdict.from('block', before).afterRefute(before, set('medium'));
    expect(verdict.level).toBe('block');
    expect(verdict.lowered).toBe(false);
  });

  test('a level the survivors still compel does not move', () => {
    const before = set('high', 'high');
    const verdict = Verdict.from(undefined, before).afterRefute(before, set('high'));
    expect(verdict.level).toBe('block');
    expect(verdict.lowered).toBe(false);
  });

  test('a pass that dropped nothing changes nothing', () => {
    const before = set('high', 'nit');
    const verdict = Verdict.from('block', before);
    expect(verdict.afterRefute(before, before)).toBe(verdict);
  });

  test('a review with no recommendation of its own is still re-judged', () => {
    // The level was the findings' floor all along, so the floor is what moved.
    const before = set('medium');
    const verdict = Verdict.from(undefined, before).afterRefute(before, set());
    expect(verdict.level).toBe('approve');
    expect(verdict.loweredFrom).toBe('needs_work');
    expect(verdict.reported).toBeUndefined();
  });
});

describe('a review that did not finish', () => {
  test('withholds approval, because it never looked for what it missed', () => {
    // `approve` asserts an absence, and a run stopped by its ceilings has not
    // established one. Reporting it as an approval is the worst thing this
    // tool could do.
    const stopped = Verdict.stopped(FindingSet.from([], new StaticFiles({})));
    expect(stopped.label).toBe('INCOMPLETE');
    expect(stopped.complete).toBe(false);
    // `level` is absent, not qualified: `verdict.level === 'approve'` is the
    // obvious way to gate on this, and it must not pass for an unfinished run.
    const json = stopped.toJSON();
    expect(json).toEqual({ complete: false, floor: 'approve', raised: false });
    expect(json.level).toBeUndefined();
  });

  test('keeps the findings it did reach', () => {
    // They are true whatever stopped the run. Only the claim that nothing
    // else is wrong is withheld.
    const found = FindingSet.from([reported({ severity: 'critical' })], new StaticFiles({ [PATH]: FILE }));
    expect(Verdict.stopped(found).level).toBe('block');
  });

  test('a completed verdict still says so', () => {
    expect(Verdict.from('approve', FindingSet.from([], new StaticFiles({}))).complete).toBe(true);
    expect(Verdict.from('approve', FindingSet.from([], new StaticFiles({}))).label).toBe('APPROVE');
  });
});
