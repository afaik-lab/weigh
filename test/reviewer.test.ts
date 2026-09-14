import { describe, expect, test } from 'bun:test';
import { CoverageLedger, ReviewOutputParser, describeCall } from '../src/reviewer.js';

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

describe('naming a tool call while it runs', () => {
  test('a read is named by its path', () => {
    expect(describeCall('file_read', '{"path":"src/cart.ts"}')).toBe('src/cart.ts');
  });

  test('a grep is named by its pattern, and where it looked', () => {
    expect(describeCall('grep', '{"pattern":"parseInt","path":"src"}')).toBe('parseInt  in src');
  });

  test('a grep with no path is still named by its pattern', () => {
    expect(describeCall('grep', '{"pattern":"parseInt"}')).toBe('parseInt');
  });

  test('pagination and the rest are not worth a watcher\'s attention', () => {
    expect(describeCall('file_read', '{"path":"a.ts","offset":200,"limit":50}')).toBe('a.ts');
  });

  test('garbled arguments still leave a call to report', () => {
    // Measured: Haiku 4.5 truncates large tool arguments mid-string. The call
    // happened; only its name is unknown.
    expect(describeCall('file_read', '{"path":"src/ca')).toBeUndefined();
  });

  test('a call with no arguments at all', () => {
    expect(describeCall('report_review', undefined)).toBeUndefined();
  });

  test('arguments of the wrong type are ignored rather than printed raw', () => {
    expect(describeCall('file_read', '{"path":["a.ts"]}')).toBeUndefined();
  });
});
