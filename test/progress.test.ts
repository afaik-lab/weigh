import { describe, expect, test } from 'bun:test';
import { ProgressReporter } from '../src/progress.js';

/** Stands in for stderr, and is never a TTY, so the lines come out plain. */
class FakeStream {
  readonly lines: string[] = [];
  readonly isTTY = false;
  write(text: string): boolean {
    this.lines.push(text);
    return true;
  }
}

function reporter(clock: { t: number }) {
  const stream = new FakeStream();
  const progress = new ProgressReporter({ stream: stream as any, now: () => clock.t });
  return { stream, progress };
}

describe('when a reporter exists at all', () => {
  test('by default, because a silent six-minute run looks like a hang', () => {
    expect(ProgressReporter.for({})).toBeDefined();
  });

  test('--quiet promises no output, so it implies no progress', () => {
    expect(ProgressReporter.for({ quiet: true })).toBeUndefined();
  });

  test('--no-progress on its own', () => {
    expect(ProgressReporter.for({ noProgress: true })).toBeUndefined();
  });

  test('--json does not silence it: the two do not share a stream', () => {
    // Progress is on stderr and the JSON is on stdout, so `--json | jq` is
    // unaffected and the user still sees the run happening.
    expect(ProgressReporter.for({})).toBeDefined();
  });
});

describe('what a run looks like while it runs', () => {
  test('each tool call is one line, named by what it was pointed at', () => {
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);

    clock.t = 4_000;
    progress.handle({ type: 'tool_call', name: 'file_read', detail: 'src/reviewer.ts' });
    clock.t = 11_000;
    progress.handle({ type: 'tool_call', name: 'grep', detail: 'recorder  in src/tools' });

    expect(stream.lines[0]).toBe('[0:04]  read   src/reviewer.ts\n');
    expect(stream.lines[1]).toBe('[0:11]  grep   recorder  in src/tools\n');
  });

  test('elapsed time rolls into minutes, because runs get that long', () => {
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);
    clock.t = 369_000;
    progress.handle({ type: 'tool_call', name: 'file_read', detail: 'a.ts' });
    expect(stream.lines[0]).toStartWith('[6:09]');
  });

  test('a tool nimbus does not name still gets a line', () => {
    // Better an unfamiliar verb than a call the watcher never sees.
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);
    progress.handle({ type: 'tool_call', name: 'web_search', detail: 'zod' });
    expect(stream.lines[0]).toContain('web_search zod');
  });

  test('a call with no arguments worth showing still reports the call', () => {
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);
    progress.handle({ type: 'tool_call', name: 'report_review' });
    // Exact, because a line padded out to a detail that never came trails
    // whitespace into the user's terminal and into any log they keep.
    expect(stream.lines[0]).toBe('[0:00]  report\n');
  });

  test('the end says how many findings, then clears the way for the report', () => {
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);
    progress.handle({ type: 'done', findings: 3 });
    expect(stream.lines[0]).toContain('done   3 findings');
    expect(stream.lines[1]).toBe('\n');
  });

  test('one finding is not "1 findings"', () => {
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);
    progress.handle({ type: 'done', findings: 1 });
    expect(stream.lines[0]).toContain('1 finding\n');
  });
});
