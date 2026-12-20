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

  test('leads with the recommendation, how many findings, and when', () => {
    expect(markdown().split('\n')[0]).toBe('### 🔴 Block · 2 findings · Oct 19, 2026, 12:00 UTC');
  });

  test('numbers the findings the way the terminal does, with severity and confidence beside the number', () => {
    const out = markdown();
    expect(out).toContain(
      '**#&#8288;1** · 🔴 **high** · correctness · 80% confidence\\\n**Integer overflow on large quantities**',
    );
    expect(out).toContain('**#&#8288;2** · ⚪ **low** · correctness · 80% confidence\\\n**Unused**');
  });

  test('writes no HTML, so a reader that does not render it sees no tags', () => {
    const dropped = new Suppression(finding({ severity: 'low', line: 7, title: 'Argued away' }), 'code', 'guarded');
    const out = markdown(stored({ findings: new FindingSet([finding()], [dropped]) }));
    expect(out).not.toMatch(/<(details|summary|sub|br|table)\b/);
  });

  test('evidence is a fenced block, fenced longer than any fence inside it', () => {
    const tricky = finding({ evidence: [{ path: PATH, line: 3, snippet: 'const doc = `\n```js\nx\n```\n`;' }] });
    const out = markdown(stored({ findings: new FindingSet([tricky]) }));
    expect(out).toContain('````ts\nconst doc = `\n```js\nx\n```\n`;\n````');
  });

  test('a snippet is fenced with no language when its file is not one a page colours', () => {
    const plain = finding({ evidence: [{ path: 'Dockerfile', line: 1, snippet: 'FROM node' }] });
    expect(markdown(stored({ findings: new FindingSet([plain]) }))).toContain('```\nFROM node\n```');
  });

  test('every location goes through the locator', () => {
    const links: Locator = { at: (path, line) => `[${path}#L${line}](https://example.test/${path}#L${line})` };
    const out = markdown(stored(), links);
    expect(out).toContain('[src/total.ts#L3](https://example.test/src/total.ts#L3)');
    expect(out).not.toContain('`src/total.ts:3`');
  });

  test('the finding’s own location is said when no snippet already names it', () => {
    const elsewhere = finding({ evidence: [{ path: PATH, line: 5, snippet: 'const line4 = 4;' }] });
    const out = markdown(stored({ findings: new FindingSet([elsewhere]) }));
    expect(out).toContain('**Integer overflow on large quantities**\n\n`src/total.ts:3`\n\n');
  });

  test('what was not reported is listed after the findings, with why', () => {
    const dropped = new Suppression(finding({ severity: 'low', line: 7, title: 'Argued away' }), 'code', 'guarded on line 2');
    const out = markdown(stored({ findings: new FindingSet([finding()], [dropped]) }));
    const start = out.indexOf('### Not reported (1)');
    expect(start).toBeGreaterThan(out.indexOf('**Integer overflow on large quantities**'));
    const section = out.slice(start, out.indexOf('###', start + 1));
    expect(section).toContain('`src/total.ts:7` Argued away\\\n  code · `');
    expect(section).toContain('guarded on line 2');
  });

  test('coverage lists the files the review opened', () => {
    expect(markdown()).toContain('### Coverage\n\nRead 1 of 1 changed files.\n\n**Opened (1)**\n\n- `src/total.ts`');
  });

  test('the run details use the panel’s labels, and name the review rather than a local path', () => {
    const out = markdown();
    expect(out).toContain('### Run details\n\n| Detail | Value |\n| --- | --- |\n| Branch | `feat/total` |');
    expect(out).toContain('| Head | `1234567890` |');
    expect(out).toContain('| Model | claude-sonnet-5 · high |');
    expect(out).toContain('| Review id | `run-1` |');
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
    expect(out).toContain('### Earlier findings (1)\n\nCompared with review `run-0` · 1 superseded.');
    expect(out).toContain('- 🟣 **superseded** · `src/total.ts:9` Was here → #&#8288;1\\\n  the code moved');
  });

  test('an empty review says so', () => {
    const empty = new FindingSet([]);
    const out = markdown(stored({ findings: empty, verdict: Verdict.from(undefined, empty) }));
    expect(out.split('\n')[0]).toBe('### 🟢 Approve · nothing to fix · Oct 19, 2026, 12:00 UTC');
    expect(out).not.toContain('\n---\n');
  });

  test('comes in sections, so a size limit can drop findings from the bottom', () => {
    const kinds = new MarkdownFormat().sections(ReviewView.of(stored())).map((s) => s.kind);
    expect(kinds).toEqual(['banner', 'summary', 'finding', 'finding', 'coverage', 'details']);
  });
});

describe('the model’s prose, made safe for a page', () => {
  test('HTML cannot close a section early or hide the rest of the page', () => {
    expect(MarkdownText.line('stops at </details> and <!-- here')).toBe('stops at &lt;/details&gt; and &lt;!-- here');
  });

  test('a number does not link to an issue or pull request', () => {
    expect(MarkdownText.prose('see #12 and org/repo#3')).toBe('see #&#8288;12 and org/repo#&#8288;3');
    expect(MarkdownText.prose('`#12` stays as written')).toBe('`#12` stays as written');
    expect(MarkdownText.number(3)).toBe('#&#8288;3');
  });

  test('an escaped entity is not mistaken for a reference', () => {
    expect(MarkdownText.prose('ask @octocat')).toBe('ask @&#8203;octocat');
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
    expect(out).toContain('**Two lines**');
  });
});

describe('text that would be slow or break a table', () => {
  test('a backslash before a pipe cannot end a table cell', () => {
    // Doubled, then the pipe escaped: GitHub reads `\\` as a backslash and
    // `\|` as a pipe, so the cell holds both and does not split.
    expect(MarkdownText.cell('a \\| b')).toBe('a \\\\\\| b');
    expect(MarkdownText.pipes('x | y')).toBe('x \\| y');
    expect(MarkdownText.pipes('a\\b \\\\| c\\')).toBe('a\\b \\\\\\\\\\| c\\');
  });

  test('long runs of spaces and backticks are handled in linear time', () => {
    const spaces = ' '.repeat(100_000) + 'x';
    const ticks = '`'.repeat(50_000) + ' ' + '``'.repeat(25_000) + 'x';
    const started = performance.now();
    MarkdownText.line(spaces);
    MarkdownText.fence(spaces);
    MarkdownText.prose(ticks);
    MarkdownText.pipes('\\'.repeat(100_000) + 'x');
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test('a code span closes only at a run of the same length', () => {
    expect(MarkdownText.prose('``a ` <b>`` <i>')).toBe('``a ` <b>`` &lt;i&gt;');
    expect(MarkdownText.prose('`` open <b> ` x')).toBe('`` open &lt;b&gt; ` x');
  });

  test('line breaks and the space around them fold to one space', () => {
    expect(MarkdownText.line('one  \n\n   two\nthree')).toBe('one two three');
  });
});

describe('file paths in the coverage', () => {
  // Two unread Python files: in plain markdown `__init__` renders as a bold
  // `init`, so a path left in prose is no longer the file's name.
  const thin = () => {
    const coverage = new CoverageLedger([PATH, 'pkg/__init__.py', 'pkg/__main__.py']);
    coverage.record(PATH);
    return stored({ coverage });
  };

  test('the coverage sentence gives the count, and the list names the files as code', () => {
    const out = markdown(thin());
    expect(out).toContain('### Coverage\n\nRead 1 of 3 changed files.\n\n**Not opened (2)**');
    expect(out).toContain('- `pkg/__init__.py`');
    expect(out).not.toContain('unread: pkg/');
  });

  test('the note qualifying the verdict writes each unread path as code', () => {
    const out = markdown(thin());
    expect(out).toContain(
      '- read 1 of 3 changed files · unread: `pkg/__init__.py`, `pkg/__main__.py` — thin ground for a recommendation',
    );
  });

  test('the terminal report still names them in its own line', () => {
    expect(ReviewView.of(thin()).footer.coverage).toBe(
      'read 1 of 3 changed files · unread: pkg/__init__.py, pkg/__main__.py',
    );
  });
});
