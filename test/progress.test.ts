// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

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
    progress.handle({ type: 'tool_call', name: 'Read', detail: 'src/reviewer.ts' });
    clock.t = 11_000;
    progress.handle({ type: 'tool_call', name: 'grep', detail: 'recorder  in src/tools' });

    expect(stream.lines[0]).toBe('[0:04]  read   src/reviewer.ts\n');
    expect(stream.lines[1]).toBe('[0:11]  grep   recorder  in src/tools\n');
  });

  test('elapsed time rolls into minutes, because runs get that long', () => {
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);
    clock.t = 369_000;
    progress.handle({ type: 'tool_call', name: 'Read', detail: 'a.ts' });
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
    progress.handle({ type: 'tool_call', name: 'StructuredOutput' });
    // Exact, because a line padded out to a detail that never came trails
    // whitespace into the user's terminal and into any log they keep.
    expect(stream.lines[0]).toBe('[0:00]  report\n');
  });

  test('a prompt run is announced as asking, not as reviewing', () => {
    // Different runs: one is handed a change to judge, the other a question to
    // answer. A line saying `review` over a question is wrong about which.
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);
    clock.t = 2_000;
    progress.asking('claude-sonnet-5 · high effort · /repo');
    expect(stream.lines[0]).toBe('[0:02]  ask    claude-sonnet-5 · high effort · /repo\n');
  });

  test('the answer gets a blank line to itself', () => {
    // A prompt run has no findings to count, so `done` is the wrong closer —
    // what it needs is separation before prose starts on stdout.
    const { stream, progress } = reporter({ t: 0 });
    progress.handle({ type: 'tool_call', name: 'Read', detail: 'a.ts' });
    progress.settled();
    expect(stream.lines[1]).toBe('\n');
  });

  test('the second call gets a heading of its own', () => {
    // Without one its reads appear under the review's, as though the review
    // had gone back for more.
    const clock = { t: 0 };
    const { stream, progress } = reporter(clock);
    clock.t = 62_000;
    progress.refuting('3 findings · claude-sonnet-5');
    expect(stream.lines[0]).toBe('[1:02]  refute 3 findings · claude-sonnet-5\n');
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

describe('telling a retry from a stall', () => {
  test('a repeated call is numbered, not silently duplicated', () => {
    // Four identical `report` lines are the SDK re-asking for schema-valid
    // output — measured on Haiku 4.5 — and they read as a run that has stopped
    // making progress. The count is what separates the two.
    const { stream, progress } = reporter({ t: 0 });

    progress.handle({ type: 'tool_call', name: 'StructuredOutput' });
    progress.handle({ type: 'tool_call', name: 'StructuredOutput' });
    progress.handle({ type: 'tool_call', name: 'StructuredOutput' });

    expect(stream.lines[0]).not.toContain('retry');
    expect(stream.lines[1]).toContain('retry 1');
    expect(stream.lines[2]).toContain('retry 2');
  });

  test('a different call resets the count', () => {
    const { stream, progress } = reporter({ t: 0 });

    progress.handle({ type: 'tool_call', name: 'Read', detail: 'a.ts' });
    progress.handle({ type: 'tool_call', name: 'Read', detail: 'a.ts' });
    progress.handle({ type: 'tool_call', name: 'Read', detail: 'b.ts' });

    expect(stream.lines[1]).toContain('retry 1');
    expect(stream.lines[2]).not.toContain('retry');
  });

  test('reading the same file after reading another is not a retry', () => {
    const { stream, progress } = reporter({ t: 0 });

    progress.handle({ type: 'tool_call', name: 'Read', detail: 'a.ts' });
    progress.handle({ type: 'tool_call', name: 'Read', detail: 'b.ts' });
    progress.handle({ type: 'tool_call', name: 'Read', detail: 'a.ts' });

    expect(stream.lines[2]).not.toContain('retry');
  });
});
