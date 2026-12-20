// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import type { ReviewContext } from '../src/context.js';
import { Finding, FindingSet, StaticFiles, Suppression, Verdict, type ReportedFinding } from '../src/findings.js';
import { MarkdownFormat, MarkdownText, ReviewView, type Locator } from '../src/format/index.js';
import { Outcome, Reconciliation } from '../src/reconcile/index.js';
import { ReviewRecord, StoredReview } from '../src/record/index.js';
import { CoverageLedger, type ReviewResult } from '../src/reviewer.js';
import { Spend } from '../src/usage.js';

const PATH = 'src/total.ts';
const FILE = Array.from({ length: 30 }, (_, i) => `const line${i} = ${i};`).join('\n');

function finding(over: Partial<ReportedFinding> = {}): Finding {
  return Finding.from(
    {
      severity: 'high',
      category: 'correctness',
      title: 'Integer overflow on large quantities',
      body: 'price times qty can exceed Number.MAX_SAFE_INTEGER, and the result is silently wrong rather than an error the caller can see.',
      path: PATH,
      line: 3,
      evidence: [{ path: PATH, line: 3, snippet: 'const line2 = 2;' }],
      confidence: 0.8,
      suggestion: 'Check the bound before multiplying.',
      ...over,
    },
    new StaticFiles({ [PATH]: FILE }),
  );
}

function context(): ReviewContext {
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
    },
    workspace: { mode: 'worktree', reason: 'reviewing a commit', submodules: [] },
    profile: {} as any,
    files: [],
    diff: '',
    totals: { files: 1, additions: 1, deletions: 1 },
    estimate: { chars: 0, approxTokens: 0, filesOmitted: 0 },
  };
}

function stored(over: Partial<ReviewResult> = {}, path = '/home/someone/.weigh/reviews/run-1.json'): StoredReview {
  const findings = over.findings ?? new FindingSet([finding(), finding({ severity: 'low', line: 5, title: 'Unused' })]);
  const coverage = new CoverageLedger([PATH]);
  coverage.record(PATH);
  const result: ReviewResult = {
    findings,
    summary: 'One real problem in the total.',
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
  const record = new ReviewRecord('run-1', context(), result, new Date('2026-10-19T12:00:00.000Z'), { confidenceFloor: 0.5 });
  return StoredReview.parse(JSON.stringify(record.toJSON()), path);
}

const markdown = (review: StoredReview = stored(), locator?: Locator) => new MarkdownFormat(locator).render(review);

describe('the markdown format', () => {
  test('has no terminal colour, even when colour is forced', () => {
    const before = process.env.FORCE_COLOR;
    process.env.FORCE_COLOR = '1';
    try {
      expect(markdown()).not.toContain('\u001b[');
    } finally {
      if (before === undefined) delete process.env.FORCE_COLOR;
      else process.env.FORCE_COLOR = before;
    }
  });

  test('wraps nothing: a long body stays on one line for the page to fold', () => {
    const body = finding().body;
    expect(markdown().split('\n')).toContain(body);
  });

  test('leads with the recommendation and what it rests on', () => {
    expect(markdown().split('\n')[0]).toBe('**BLOCK** · 1 high, 1 low');
  });

  test('numbers the findings the way the terminal does', () => {
    const out = markdown();
    expect(out).toContain('#### 1. Integer overflow on large quantities');
    expect(out).toContain('#### 2. Unused');
    expect(out).toContain('| 2 | low | `src/total.ts:5` | Unused |');
  });

  test('evidence is a fenced block, fenced longer than any fence inside it', () => {
    const tricky = finding({ evidence: [{ path: PATH, line: 3, snippet: 'const doc = `\n```js\nx\n```\n`;' }] });
    const out = markdown(stored({ findings: new FindingSet([tricky]) }));
    expect(out).toContain('````\nconst doc = `\n```js\nx\n```\n`;\n````');
  });

  test('every location goes through the locator', () => {
    const links: Locator = { at: (path, line) => `[${path}#L${line}](https://example.test/${path}#L${line})` };
    const out = markdown(stored(), links);
    expect(out).toContain('[src/total.ts#L3](https://example.test/src/total.ts#L3)');
    expect(out).not.toContain('`src/total.ts:3`');
  });

  test('a pipe in a title does not break the index table', () => {
    const piped = finding({ title: 'a || b is always true' });
    const out = markdown(stored({ findings: new FindingSet([piped, finding({ severity: 'low', line: 5 })]) }));
    expect(out).toContain('| a \\|\\| b is always true |');
  });

  test('what was not reported is listed, closed', () => {
    const dropped = new Suppression(finding({ severity: 'low', line: 7, title: 'Argued away' }), 'code', 'guarded on line 2');
    const out = markdown(stored({ findings: new FindingSet([finding()], [dropped]) }));
    const start = out.indexOf('<details>\n<summary>1 not reported</summary>');
    expect(start).toBeGreaterThan(-1);
    const end = out.indexOf('</details>', start);
    expect(out.slice(start, end)).toContain('Argued away');
    expect(out.slice(start, end)).toContain('code · `');
    expect(out.slice(start, end)).toContain('guarded on line 2');
  });

  test('the run details are closed, and name the review rather than a local path', () => {
    const out = markdown();
    expect(out).toContain('<summary>Run details</summary>');
    expect(out).toContain('- **review** `run-1`');
    expect(out).not.toContain('/home/someone');
  });

  test('the comparison with the last review points at this report’s numbers', () => {
    const now = finding();
    const reconciled = new Reconciliation(
      'run-0',
      '2026-10-18T09:00:00.000Z',
      [new Outcome(finding({ line: 9, title: 'Was here' }), 'superseded', 'the code moved', now)],
      [],
    );
    const out = markdown(stored({ findings: new FindingSet([now]), reconciled }));
    expect(out).toContain('### Since the last review · 1 superseded');
    expect(out).toContain('- **superseded** · `src/total.ts:9` Was here → #1<br>the code moved');
  });

  test('an empty review says so', () => {
    const empty = new FindingSet([]);
    const out = markdown(stored({ findings: empty, verdict: Verdict.from(undefined, empty) }));
    expect(out.split('\n')[0]).toBe('**APPROVE** · nothing to fix');
    expect(out).toContain('\n\nNo findings.\n\n');
  });

  test('comes in sections, so a size limit can drop findings from the bottom', () => {
    const kinds = new MarkdownFormat().sections(ReviewView.of(stored())).map((s) => s.kind);
    expect(kinds).toEqual(['banner', 'summary', 'headline', 'index', 'severity', 'finding', 'severity', 'finding', 'footer']);
  });
});

describe('the model’s prose, made safe for a page', () => {
  test('HTML cannot close a section early or hide the rest of the page', () => {
    expect(MarkdownText.line('stops at </details> and <!-- here')).toBe('stops at &lt;/details&gt; and &lt;!-- here');
  });

  test('a mention does not notify anyone', () => {
    expect(MarkdownText.prose('ask @octocat or @org/team')).toBe('ask @&#8203;octocat or @&#8203;org/team');
    expect(MarkdownText.prose('mail a@b.com')).toBe('mail a@b.com');
  });

  test('code spans are left exactly as written', () => {
    expect(MarkdownText.prose('use `Array<Item>` and `@Inject()` here, not <b>')).toBe(
      'use `Array<Item>` and `@Inject()` here, not &lt;b&gt;',
    );
  });

  test('a code span holds backticks', () => {
    expect(MarkdownText.code('a`b')).toBe('``a`b``');
    expect(MarkdownText.code('`x`')).toBe('`` `x` ``');
  });

  test('a title in a finding is one line, however it was written', () => {
    const out = markdown(stored({ findings: new FindingSet([finding({ title: 'Two\nlines' })]) }));
    expect(out).toContain('#### 1. Two lines');
  });
});
