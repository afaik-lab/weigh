/**
 * What the reviewer is doing, while it does it.
 *
 * A review runs for minutes — six of them on a cheaper model, which spends
 * twenty turns where a stronger one spends six. Silence for that long is
 * indistinguishable from a hang, and the user has no way to tell a model that
 * is reading carefully from one that is stuck.
 *
 * It is also not only reassurance. Which files the reviewer chooses to open is
 * the signal 2.4 tunes the prompt against, and today that choice is invisible
 * until the run ends and the coverage line reports the total.
 *
 * Everything here goes to stderr, so `nimbus review --json | jq` keeps working
 * untouched.
 */
import { Palette } from './render.js';
import type { ReviewEvent } from './reviewer.js';

/** How a tool call reads as one line: the verb, then what it was pointed at. */
const VERBS: Record<string, string> = {
  Read: 'read',
  Grep: 'grep',
  Glob: 'glob',
  WebSearch: 'search',
  WebFetch: 'fetch',
  StructuredOutput: 'report',
};

export interface ProgressOptions {
  /** Where the lines go. Defaults to stderr. */
  stream?: NodeJS.WriteStream;
  /** Clock injection, so tests are not timing-dependent. */
  now?: () => number;
}

export class ProgressReporter {
  private readonly _stream: NodeJS.WriteStream;
  private readonly _palette: Palette;
  private readonly _now: () => number;
  private readonly _startedAt: number;

  constructor(options: ProgressOptions = {}) {
    this._stream = options.stream ?? process.stderr;
    this._palette = Palette.for(this._stream);
    this._now = options.now ?? Date.now;
    this._startedAt = this._now();
  }

  /**
   * A reporter, unless the user asked for silence.
   *
   * `--quiet` promises no output at all, so it implies this. `--json` does
   * not: progress is on stderr and the JSON is on stdout, and the two do not
   * collide.
   */
  static for(options: { quiet?: boolean; noProgress?: boolean }, opts: ProgressOptions = {}): ProgressReporter | undefined {
    if (options.quiet || options.noProgress) return undefined;
    return new ProgressReporter(opts);
  }

  /** `[0:04]`, so a long run shows where the time went. */
  private _elapsed(): string {
    const seconds = Math.floor((this._now() - this._startedAt) / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  private _write(verb: string, detail: string): void {
    const line = `${this._palette.dim(`[${this._elapsed()}]`)}  ${verb.padEnd(6)} ${detail}`;
    this._stream.write(line.trimEnd() + '\n');
  }

  /** Announced before the model call, because assembly itself takes a moment. */
  start(detail: string): void {
    this._write('review', this._palette.dim(detail));
  }

  handle(event: ReviewEvent): void {
    if (event.type === 'tool_call') {
      const verb = VERBS[event.name] ?? event.name;
      this._write(verb, event.detail ? this._palette.path(event.detail) : '');
      return;
    }
    if (event.type === 'coverage_nudge') {
      // Named plainly, because a run that suddenly reads ten more files looks
      // like a hang otherwise.
      this._write('back', this._palette.dim(`read ${event.read} of ${event.expected} — sending it back`));
      return;
    }
    if (event.type === 'done') {
      const count = `${event.findings} finding${event.findings === 1 ? '' : 's'}`;
      this._write('done', this._palette.dim(count));
      // A blank line so the report that follows on stdout is not read as
      // another progress line.
      this._stream.write('\n');
    }
  }
}
