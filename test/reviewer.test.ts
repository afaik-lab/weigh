// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { CoverageGate, CoverageLedger, ReviewOutputParser, readableFiles } from '../src/reviewer.js';
import type { ContextFile } from '../src/context.js';

const review = {
  summary: 'Small change, one real problem.',
  findings: [
    {
      severity: 'high',
      category: 'correctness',
      title: 'parseInt without a radix',
      body: 'Truncates fractional input.',
      path: 'src/cart.ts',
      line: 13,
      evidence: [{ path: 'src/cart.ts', line: 13, snippet: 'parseInt(percent)' }],
      confidence: 0.7,
    },
  ],
};

describe('coverage', () => {
  const changed = ['src/cart.ts', 'src/total.ts', 'bun.lock'];

  test('counts only the changed files the reviewer opened', () => {
    const ledger = new CoverageLedger(changed);
    ledger.record('src/cart.ts');
    expect(ledger.opened).toEqual(['src/cart.ts']);
    expect(ledger.unopened).toEqual(['bun.lock', 'src/total.ts']);
    expect(ledger.describe()).toContain('read 1 of 3 changed files');
    expect(ledger.describe()).toContain('unread: bun.lock, src/total.ts');
  });

  test('ignores paths outside the change', () => {
    // Opening a neighbouring file is good practice, not coverage of the diff.
    const ledger = new CoverageLedger(changed);
    ledger.record('src/unrelated.ts');
    ledger.record(undefined);
    expect(ledger.opened).toEqual([]);
    expect(ledger.ratio).toBe(0);
  });

  test('a leading ./ is the same path', () => {
    const ledger = new CoverageLedger(changed);
    ledger.record('./src/cart.ts');
    expect(ledger.opened).toEqual(['src/cart.ts']);
  });

  test('the same file read twice counts once', () => {
    const ledger = new CoverageLedger(changed);
    ledger.record('src/cart.ts');
    ledger.record('src/cart.ts');
    expect(ledger.opened).toHaveLength(1);
  });

  test('full coverage reports no unread list to apologise for', () => {
    const ledger = new CoverageLedger(['a.ts']);
    ledger.record('a.ts');
    expect(ledger.ratio).toBe(1);
    expect(ledger.describe()).toBe('read 1 of 1 changed files');
  });

  test('a continuation says its files are the ones changed since the last review', () => {
    // "3 of 3" on a fifty-file branch would read as a thorough review of all of it.
    const ledger = new CoverageLedger(['a.ts'], true);
    ledger.record('a.ts');
    expect(ledger.describe()).toBe('read 1 of 1 files changed since the last review');
  });

  test('a change with no files is covered, not a division by zero', () => {
    const ledger = new CoverageLedger([]);
    expect(ledger.ratio).toBe(1);
    expect(ledger.describe()).toBe('no changed files');
  });
});

describe('reading what the model sent back', () => {
  const parser = new ReviewOutputParser();

  test('plain JSON, which is what a schema-honouring model returns', () => {
    expect(parser.parse(JSON.stringify(review)).findings).toHaveLength(1);
  });

  test('JSON inside a fenced block', () => {
    const text = `Here is my review:\n\n\`\`\`json\n${JSON.stringify(review)}\n\`\`\`\n`;
    expect(parser.parse(text).summary).toBe(review.summary);
  });

  test('JSON in a fence with no language, after a stray fence marker in prose', () => {
    const text = `Use \`\`\`json fences.\n\n\`\`\`\n${JSON.stringify(review)}\n\`\`\``;
    expect(parser.parse(text).summary).toBe(review.summary);
  });

  // The fence was found by a regex whose two repeats could both take the same
  // whitespace, so an opening fence followed by a long run of it and no closing
  // fence took quadratic time: about 2.5s at this length.
  test('an unclosed fence before a long run of whitespace is read in linear time', () => {
    const text = '```' + ' '.repeat(100_000) + JSON.stringify(review);
    const started = performance.now();
    expect(parser.parse(text).summary).toBe(review.summary);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test('JSON wrapped in prose', () => {
    // Recovering this beats discarding a review that was actually carried out.
    const text = `I looked at the change.\n${JSON.stringify(review)}\nLet me know if you want more.`;
    expect(parser.parse(text).findings[0]!.title).toBe('parseInt without a radix');
  });

  test('an empty review is a review', () => {
    expect(parser.parse(JSON.stringify({ findings: [], summary: 'Nothing to say.' })).findings).toEqual([]);
  });

  test('markdown prose with no object is refused, with what arrived', () => {
    // Measured: Haiku 4.5 answers exactly like this. Reporting zero findings
    // here would be a review that never happened.
    expect(() => parser.parse('## Findings\n\n**CRITICAL:** something is wrong.')).toThrow(
      'did not return a review',
    );
  });

  test('an empty answer is refused rather than read as no findings', () => {
    expect(() => parser.parse('')).toThrow('got nothing');
  });

  test('JSON of the wrong shape names the field that was wrong', () => {
    const wrong = { ...review, findings: [{ ...review.findings[0], severity: 'blocker' }] };
    expect(() => parser.parse(JSON.stringify(wrong))).toThrow('did not match the schema');
  });
});


describe('the coverage floor', () => {
  const file = (path: string, over: Partial<ContextFile> = {}): ContextFile => ({
    path,
    previousPath: null,
    status: 'modified',
    additions: 1,
    deletions: 0,
    binary: false,
    inlined: true,
    ...over,
  });

  /** What the SDK hands each hook. */
  const stopping = () => ({ hook_event_name: 'Stop', stop_hook_active: false }) as any;
  const reporting = () => ({ hook_event_name: 'PreToolUse', tool_name: 'StructuredOutput' }) as any;

  const blocked = (r: any): string | undefined => (r?.decision === 'block' ? r.reason : undefined);
  const refused = (r: any): string | undefined =>
    r?.hookSpecificOutput?.permissionDecision === 'deny'
      ? r.hookSpecificOutput.permissionDecisionReason
      : undefined;

  describe('what a run can fairly be held to', () => {
    test('a deleted file has nothing to open', () => {
      const files = [file('src/a.ts'), file('src/gone.ts', { status: 'deleted' })];
      expect(readableFiles(files)).toEqual(['src/a.ts']);
    });

    test('a binary has nothing to read', () => {
      expect(readableFiles([file('logo.png', { binary: true })])).toEqual([]);
    });

    test('a lockfile is not what anyone means by looking at the change', () => {
      const files = [file('src/a.ts'), file('bun.lock'), file('dist/out.js')];
      expect(readableFiles(files)).toEqual(['src/a.ts']);
    });
  });

  test('a run that read enough is allowed to stop', async () => {
    const ledger = new CoverageLedger(['a.ts', 'b.ts']);
    ledger.record('a.ts');
    ledger.record('b.ts');
    const gate = new CoverageGate(ledger, ['a.ts', 'b.ts'], 0.6);

    expect(await gate.report(reporting())).toEqual({});
    expect(await gate.stop(stopping())).toEqual({});
    expect(gate.nudges).toBe(0);
  });

  test('the review is refused before it is submitted, not after', async () => {
    // Submitting is an end-turn tool call: the turn is over the moment it
    // succeeds. Measured — a Stop hook fires and blocks, and the run ends a
    // second later anyway. Refusing the call is the half that can still act.
    const ledger = new CoverageLedger(['a.ts', 'b.ts']);
    const gate = new CoverageGate(ledger, ['a.ts', 'b.ts'], 0.6);

    expect(refused(await gate.report(reporting()))).toContain('opened 0 of 2');
    expect(gate.nudges).toBe(1);
  });

  test('a run that read too little is sent back, and told which files', async () => {
    const ledger = new CoverageLedger(['a.ts', 'b.ts', 'c.ts']);
    ledger.record('a.ts');
    const gate = new CoverageGate(ledger, ['a.ts', 'b.ts', 'c.ts'], 0.6);

    const reason = refused(await gate.report(reporting()));
    expect(reason).toContain('opened 1 of 3');
    expect(reason).toContain('b.ts');
    expect(reason).toContain('c.ts');
    // Naming a file it already read would send it back over its own work.
    expect(reason).not.toContain('  a.ts');
    expect(gate.nudges).toBe(1);
  });

  test('the nudge tells it not to invent findings to justify the trip', async () => {
    // Without this a model reads more and then writes findings to show for it,
    // turning a coverage problem into a false-positive problem.
    const ledger = new CoverageLedger(['a.ts', 'b.ts']);
    const gate = new CoverageGate(ledger, ['a.ts', 'b.ts'], 0.6);

    const reason = refused(await gate.report(reporting()));
    expect(reason).toContain('an empty review is a good');
    expect(reason).toContain('Do not write findings');
  });

  test('a second nudge says it is the second, and the last', async () => {
    // Byte-identical to the first is a message the model already declined to
    // act on. The wording is the only lever left.
    const gate = new CoverageGate(new CoverageLedger(['a.ts', 'b.ts']), ['a.ts', 'b.ts'], 1, 2);

    const first = refused(await gate.report(reporting()));
    expect(first).not.toContain('asked this once already');

    const second = refused(await gate.report(reporting()));
    expect(second).toContain('asked this once already');
    expect(second).toContain('last time you will be sent back');
    expect(second).not.toBe(first);
  });

  test('it gives up rather than looping forever', async () => {
    // A run that ignored two nudges will spend the budget that should have
    // paid for the review. It reports, and the footer says it was sent back.
    const ledger = new CoverageLedger(['a.ts', 'b.ts']);
    const gate = new CoverageGate(ledger, ['a.ts', 'b.ts'], 1, 2);

    expect(refused(await gate.report(reporting()))).toBeDefined();
    expect(refused(await gate.report(reporting()))).toBeDefined();
    expect(await gate.report(reporting())).toEqual({});
    expect(gate.nudges).toBe(2);
  });

  test('a floor of zero never sends anything back', async () => {
    const gate = new CoverageGate(new CoverageLedger(['a.ts']), ['a.ts'], 0);
    expect(await gate.report(reporting())).toEqual({});
    expect(await gate.stop(stopping())).toEqual({});
  });

  test('a change with nothing readable in it is not held to a floor', async () => {
    // Every file deleted, or every file a lockfile. Demanding 60% of nothing
    // would send every such run back twice on its way to saying the same thing.
    const gate = new CoverageGate(new CoverageLedger(['gone.ts']), [], 0.6);
    expect(await gate.report(reporting())).toEqual({});
  });

  test('a run that stops without submitting anything is still sent back', async () => {
    // The exit the tool hook cannot see: findings written as prose, no report
    // call. That turn did not end on a tool, so blocking it has somewhere to go.
    const gate = new CoverageGate(new CoverageLedger(['a.ts', 'b.ts']), ['a.ts', 'b.ts'], 0.6);
    expect(blocked(await gate.stop(stopping()))).toContain('opened 0 of 2');
  });

  test('each half ignores the event the other half owns', async () => {
    const gate = new CoverageGate(new CoverageLedger(['a.ts']), ['a.ts'], 1);
    expect(await gate.stop({ hook_event_name: 'PreToolUse' } as any)).toEqual({});
    expect(await gate.report({ hook_event_name: 'Stop' } as any)).toEqual({});
    expect(gate.nudges).toBe(0);
  });
});
