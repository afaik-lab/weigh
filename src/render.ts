// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Turning a review into something readable in a terminal.
 *
 * Findings are the product, so the rendering is not cosmetic: a wall of
 * unwrapped text at a fixed indent is a review nobody reads past the third
 * entry. Colour carries severity, indentation carries structure, and the
 * evidence is set apart from the claim so a reader can check one against the
 * other without parsing prose.
 */
import type { Finding, Severity, Suppression, Verdict, VerdictLevel } from './findings.js';
import type { Outcome, Reconciliation, ReconciledStatus } from './reconcile/index.js';

/** How a status reads on the page. `open` is a sentence, not a state name. */
const RECONCILED_LABEL: Record<ReconciledStatus, string> = {
  open: 'still open',
  superseded: 'superseded',
  unverified: 'unverified',
  fixed: 'fixed',
  answered: 'answered',
};

/** Below this share of changed files read, a recommendation is qualified. */
const LOW_COVERAGE = 0.5;

/** Widest line we will produce, regardless of how wide the terminal is. */
const MAX_WIDTH = 96;
const MIN_WIDTH = 48;

/**
 * ANSI styling, or nothing at all.
 *
 * Every method is a no-op on a plain palette, so callers never branch on
 * whether colour is in play — the decision is made once, here.
 */
export class Palette {
  private constructor(private readonly _enabled: boolean) {}

  /**
   * Colour when a human is watching and has not asked us not to.
   *
   * NO_COLOR is honoured whatever its value, per the convention; FORCE_COLOR
   * wins over a non-TTY so `weigh review | less -R` still has colour when
   * asked for.
   */
  static for(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv = process.env): Palette {
    if (env.NO_COLOR !== undefined) return new Palette(false);
    if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0') return new Palette(true);
    return new Palette(Boolean(stream.isTTY));
  }

  static plain(): Palette {
    return new Palette(false);
  }

  private _wrap(code: string, text: string): string {
    return this._enabled ? `\u001b[${code}m${text}\u001b[0m` : text;
  }

  bold(text: string): string {
    return this._wrap('1', text);
  }

  dim(text: string): string {
    return this._wrap('2', text);
  }

  path(text: string): string {
    return this._wrap('36', text);
  }

  good(text: string): string {
    return this._wrap('32', text);
  }

  /** The recommendation, in the colour of what it recommends. */
  verdict(level: VerdictLevel, text: string): string {
    const code: Record<VerdictLevel, string> = { block: '1;31', needs_work: '1;33', approve: '1;32' };
    return this._wrap(code[level], text);
  }

  /** Consequence, not decoration: the colour is the severity. */
  severity(severity: Severity, text: string): string {
    const code: Record<Severity, string> = {
      critical: '1;31',
      high: '31',
      medium: '33',
      low: '34',
      nit: '2',
    };
    return this._wrap(code[severity], text);
  }
}

/**
 * Greedy pack of pre-formed segments.
 *
 * A footer row is several facts joined by a separator, not prose. Folding it
 * on spaces puts the break inside "2,171 out"; folding it on the separator
 * keeps each fact whole.
 */
export function packSegments(segments: readonly string[], width: number, separator = ' · '): string[] {
  // A continued line ends with the separator, so it has to leave room for one
  // — the width was checked before that was appended, which put the line one
  // or two columns over whenever the break landed exactly on the boundary.
  // Only the last line, which is never continued, may use the full width.
  const trailing = separator.trimEnd();
  const lines: string[] = [];
  let line = '';

  segments.forEach((segment, i) => {
    const candidate = line === '' ? segment : line + separator + segment;
    const budget = i === segments.length - 1 ? width : width - trailing.length;
    if (line !== '' && candidate.length > budget) {
      lines.push(line + trailing);
      line = segment;
    } else line = candidate;
  });

  if (line) lines.push(line);
  return lines;
}

/** Greedy wrap. Words longer than the width are left alone rather than cut. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\n{2,}/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let line = '';
    for (const word of words) {
      if (line === '') line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
    lines.push('');
  }
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Trims to fit, keeping the end — the tail of a path is what identifies it. */
export function ellipsise(text: string, width: number, keep: 'head' | 'tail' = 'head'): string {
  if (text.length <= width) return text;
  if (width <= 1) return '…';
  return keep === 'head' ? text.slice(0, width - 1) + '…' : '…' + text.slice(text.length - width + 1);
}

export interface RunFooter {
  coverage: string;
  /** Changed files opened, over changed files. Qualifies the recommendation. */
  coverageRatio: number;
  model: string;
  channel: string;
  /** Reasoning depth the run was given. */
  effort?: string;
  /** Why the run stopped early, when it did. */
  stopped?: string;
  /** Times the run was sent back for reading too little. Absent means none. */
  nudges?: number;
  /** Findings the confidence floor withheld, when it withheld any. */
  withheld?: { count: number; floor: number };
  /** New findings a re-review held back, when it held any. */
  heldBack?: { count: number; floor: number };
  /** What a refute pass did, when one ran. Absent means none did. */
  refuted?: {
    dropped: number;
    kept: number;
    /** Carried from the last review and not shown to the pass. Absent means none. */
    carried?: number;
    /** Why it did not finish, when it did not. */
    stopped?: string;
  };
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cost?: number;
  durationMs: number;
  base: string;
  baseSha: string;
  head: string;
  /**
   * What the review was told about this repository before it started.
   *
   * On the page because it changes how the findings should be read: a review
   * that knew the house conventions and still reported one is saying something
   * different from a review that was never told. Absent when nothing was
   * recalled, which is the state of an unprimed repository.
   */
  recalled?: string;
  /**
   * The review this one continued, when it continued one.
   *
   * On the page because a continuation's findings are not all its own: some
   * were carried from the review named here, and a reader judging this report
   * should be able to go and read that one.
   */
  continued?: string;
  /**
   * Where the review was written, when it was kept.
   *
   * On the page because it is how anyone reaches this review again — to refute
   * it later, or to correct a finding in it. Absent when nothing was written.
   */
  saved?: string;
}

/**
 * Lays out one review.
 *
 * Width and palette are fixed at construction so every method below can treat
 * them as settled — the alternative is threading a "should I colour this"
 * question through every call that formats a string.
 */
export class ReviewRenderer {
  private readonly _width: number;

  constructor(
    private readonly _palette: Palette,
    columns: number | undefined,
  ) {
    this._width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, columns ?? 80));
  }

  static for(stream: { isTTY?: boolean; columns?: number }): ReviewRenderer {
    return new ReviewRenderer(Palette.for(stream), stream.columns);
  }

  review(
    summary: string,
    groups: Map<Severity, Finding[]>,
    verdict: Verdict,
    footer: RunFooter,
    /** What a refute pass took out, listed after what survived it. */
    suppressed: readonly Suppression[] = [],
    /** This review against the last one, when there was a last one. */
    reconciled?: Reconciliation,
  ): string {
    // Numbered once, here, so the index and the detail below cannot disagree
    // about which finding is #3.
    const numbered: Array<[number, Finding]> = [];
    for (const findings of groups.values()) for (const finding of findings) numbered.push([numbered.length + 1, finding]);

    const out: string[] = [this._banner(verdict, numbered.length, groups, footer), ''];

    if (summary.trim()) {
      out.push(...wrap(summary.trim(), this._width));
      // The summary was written by the first call, about findings the second
      // one has since taken away. It may argue for something no longer in
      // the report, and nothing else on the page says so.
      const dropped = footer.refuted?.dropped ?? 0;
      if (dropped > 0) {
        out.push(
          this._palette.dim(
            `Written before a second pass removed ${dropped} finding${dropped === 1 ? '' : 's'}.`,
          ),
        );
      }
      out.push('');
    }

    if (numbered.length === 0) {
      out.push(this._palette.good('No findings.'), '');
    } else {
      // The headline, lifted out of the summary prose. The first finding is
      // the most severe by construction, and a reader who stops after one line
      // should be looking at the right one.
      out.push(...this._headline(numbered[0]![1], numbered[0]![0]), '');
      // An index earns its space once there is more than one thing to index.
      if (numbered.length > 1) out.push(...this._index(numbered), '');

      for (const [severity, findings] of groups) {
        out.push(this._severityHeading(severity, findings.length), '');
        for (const finding of findings) {
          const n = numbered.find(([, f]) => f === finding)![0];
          out.push(...this._finding(finding, n), '');
        }
      }
    }

    if (suppressed.length) out.push(...this._suppressed(suppressed), '');
    if (reconciled) out.push(...this._reconciled(reconciled, numbered), '');

    out.push(...this._footer(footer, verdict));
    return out.join('\n') + '\n';
  }

  /**
   * What a second pass took out, and what it rested on.
   *
   * Last, and shorter than a finding: these are not being reported, they are
   * being accounted for. But they are shown, because a finding that vanishes
   * between the review and the report is indistinguishable from one that was
   * never written — and a reader who cannot see the kill cannot disagree with
   * it. The ground and the reason are the whole point of the section; a line
   * saying only "2 dropped" would be worse than saying nothing.
   */
  private _suppressed(suppressed: readonly Suppression[]): string[] {
    const indent = '  ';
    const body = this._width - indent.length;
    // "not reported" rather than "dropped". These now arrive from three
    // places: a refute pass that argued one away, a confidence floor that
    // withheld one without arguing at all, and a human who answered this
    // finding and said not to raise it again. The ground on each line says
    // which one, and the reason beside it says in whose words.
    const lines = [this._heading('suppressed', `${suppressed.length} not reported`), ''];

    suppressed.forEach((suppression, i) => {
      if (i > 0) lines.push('');
      const { finding } = suppression;
      lines.push(`${indent}${this._palette.path(`${finding.path}:${finding.line}`)}`);
      for (const line of wrap(finding.title, body)) lines.push(indent + line);
      // Two dim runs, not one. The ground and the fingerprint are short facts
      // and pack together; the reason is a sentence and has to wrap.
      // `packSegments` only ever breaks between segments, so a reason longer
      // than the measure hangs over the right margin and leaves its separator
      // dangling at the end of the line.
      for (const line of packSegments([suppression.ground, finding.id], body)) {
        lines.push(indent + this._palette.dim(line));
      }
      for (const line of wrap(suppression.reason ?? 'No reason given.', body)) {
        lines.push(line ? indent + this._palette.dim(line) : '');
      }
    });
    return lines;
  }

  /**
   * This review against the last one.
   *
   * After the findings, because what is wrong now comes before what used to be
   * wrong — but before the footer, because this is about the code and the
   * footer is about the run. Each line carries the reason behind its status: a
   * bare "fixed" is a claim, and the reader has to be able to disagree with it.
   *
   * The pointer is the number in *this* report, taken from the same numbering
   * the index uses, so "still open → #2" and "#2" below cannot disagree about
   * which finding they mean.
   */
  private _reconciled(reconciled: Reconciliation, numbered: ReadonlyArray<[number, Finding]>): string[] {
    const indent = '  ';
    const label = Math.max(...Object.values(RECONCILED_LABEL).map((l) => l.length));
    const gutter = indent.length + label + 2;
    const outcomes = reconciled.ordered();
    const lines = [this._heading('since the last review', reconciled.describe()), ''];

    // The last review reported nothing, so there is nothing to have become of
    // anything. A heading over an empty space reads as a bug, and the fact
    // itself is worth a line: a clean review before this one is context for
    // whatever is above.
    if (outcomes.length === 0) {
      const said = reconciled.fresh.length
        ? 'The last review reported no findings, so every finding above is new.'
        : 'The last review reported no findings.';
      for (const line of wrap(said, this._width - indent.length)) {
        lines.push(indent + this._palette.dim(line));
      }
      return lines;
    }

    // Sized to the paths it actually holds, not to the widest one allowed. A
    // fixed column pads a short path out to 34 and charges the title for it.
    const locationWidth = Math.min(
      34,
      Math.max(...outcomes.map((o) => `${o.finding.path}:${o.finding.line}`.length)),
    );

    for (const outcome of outcomes) {
      const { finding } = outcome;
      const pointer = this._pointer(outcome, numbered);
      const where = ellipsise(`${finding.path}:${finding.line}`, locationWidth, 'tail');
      const title = ellipsise(finding.title, Math.max(8, this._width - gutter - locationWidth - 2 - pointer.length));
      lines.push(
        indent +
          this._status(outcome, RECONCILED_LABEL[outcome.status].padEnd(label)) +
          '  ' +
          this._palette.path(where.padEnd(locationWidth)) +
          '  ' +
          title +
          (pointer ? this._palette.dim(pointer) : ''),
      );
      for (const line of wrap(outcome.reason, this._width - gutter)) {
        lines.push(' '.repeat(gutter) + this._palette.dim(line));
      }
    }
    return lines;
  }

  /** `  → #2`, when this run reported the same problem and numbered it. */
  private _pointer(outcome: Outcome, numbered: ReadonlyArray<[number, Finding]>): string {
    const restated = outcome.restatedAs;
    if (!restated) return '';
    const entry = numbered.find(([, f]) => f.id === restated.id);
    return entry ? `  → #${entry[0]}` : '';
  }

  /**
   * A status, coloured by what it means for the reader.
   *
   * A fix is good news and reads as it. Anything still standing is painted by
   * the finding's own severity, because that is what it costs to leave. An
   * `unverified` is dim: it is the absence of an answer, and colouring it would
   * give it a weight it has not earned. An `answered` is dim too: it is out of
   * the report, but nothing was fixed, so it is not good news either.
   */
  private _status(outcome: Outcome, text: string): string {
    if (outcome.status === 'fixed') return this._palette.good(text);
    if (outcome.status === 'unverified' || outcome.status === 'answered') return this._palette.dim(text);
    return this._palette.severity(outcome.finding.severity, text);
  }

  /** `BLOCK · 1 high, 2 medium` — the recommendation, and what it rests on. */
  private _banner(
    verdict: Verdict,
    total: number,
    groups: Map<Severity, Finding[]>,
    footer: RunFooter,
  ): string {
    const counts = [...groups].map(([severity, findings]) => `${findings.length} ${severity}`).join(', ');
    // "nothing to fix" is a claim about the code. A run that stopped early has
    // not earned it — all it can say is that it reported nothing.
    const tail = total > 0 ? counts : verdict.complete ? 'nothing to fix' : 'nothing reported';
    // Painted by level normally, and as a warning when the run did not finish
    // — an unfinished review coloured green is the mistake this guards.
    const head = verdict.complete
      ? this._palette.verdict(verdict.level, verdict.label)
      : this._palette.verdict('needs_work', verdict.label);
    const lines = [`${head}  ${this._palette.dim(tail)}`];

    // Saying so is the point: a reader who disagrees needs to know the
    // recommendation was not the one the reviewer gave.
    if (verdict.raised) {
      lines.push(this._palette.dim(`  raised from "${verdict.reported}" — the findings below do not support it`));
    }
    // Named from the level it came down from, not from what the model said:
    // a verdict can be lowered from `block` and still sit above a `reported`
    // of `approve`, and both lines are then true at once.
    if (verdict.loweredFrom) {
      lines.push(
        this._palette.dim(
          `  lowered from "${verdict.loweredFrom}" — a second pass removed the findings it rested on`,
        ),
      );
    }

    // A recommendation is only as good as what was read to reach it, and an
    // approval is where that matters most — it is the answer that ends the
    // conversation. The coverage line in the footer says the same thing, but
    // by then the reader has already taken the verdict at face value.
    if (footer.coverageRatio < LOW_COVERAGE) {
      lines.push(this._palette.dim(`  ${footer.coverage} — thin ground for a recommendation`));
    }
    return lines.join('\n');
  }

  /** The one finding to read first, set apart from the prose. */
  private _headline(finding: Finding, n: number): string[] {
    const marker = this._palette.severity(finding.severity, '▸');
    const lines = [`${marker} ${this._palette.bold(`#${n}`)} ${this._palette.bold(finding.title)}`];
    for (const line of wrap(`${finding.path}:${finding.line}`, this._width - 2)) {
      lines.push(`  ${this._palette.path(line)}`);
    }
    return lines;
  }

  /**
   * Every finding on one screen, before any of them is argued.
   *
   * A reader deciding whether to read the detail wants the shape of the review
   * first: how many, how bad, and where.
   */
  private _index(numbered: ReadonlyArray<[number, Finding]>): string[] {
    // Never narrower than its own heading: a column labelled "sev" is a column
    // nobody reads twice.
    const severityWidth = Math.max(...numbered.map(([, f]) => f.severity.length), 'severity'.length);
    const gutterWidth = Math.max(...numbered.map(([n]) => `${n}`.length));
    // The location gets whatever a title needs least, within reason: a path
    // truncated to nothing is not a location anyone can act on.
    const fixed = gutterWidth + 2 + severityWidth + 2;
    const locationWidth = Math.max(16, Math.min(34, this._width - fixed - 24));
    const titleWidth = this._width - fixed - locationWidth - 2;

    const header = this._palette.dim(
      `${'#'.padStart(gutterWidth)}  ${'severity'.padEnd(severityWidth)}  ${'location'.padEnd(locationWidth)}  finding`,
    );

    const rows = numbered.map(([n, finding]) => {
      const gutter = this._palette.dim(`${n}`.padStart(gutterWidth));
      const severity = this._palette.severity(finding.severity, finding.severity.padEnd(severityWidth));
      const where = ellipsise(`${finding.path}:${finding.line}`, locationWidth, 'tail');
      const title = ellipsise(finding.title, titleWidth);
      return `${gutter}  ${severity}  ${this._palette.path(where.padEnd(locationWidth))}  ${title}`;
    });
    return [header, ...rows];
  }

  /** `── high ──────────────── 2 findings ──`, severity-coloured. */
  private _severityHeading(severity: Severity, count: number): string {
    return this._heading(severity, `${count} finding${count === 1 ? '' : 's'}`, (text) =>
      this._palette.severity(severity, text),
    );
  }

  /** A rule with a label at one end and a count at the other. */
  private _heading(label: string, tail: string, paint: (text: string) => string = (t) => this._palette.dim(t)): string {
    const head = `── ${label} `;
    const fill = Math.max(2, this._width - head.length - tail.length - 4);
    return paint(this._palette.bold(head)) + this._palette.dim('─'.repeat(fill)) + this._palette.dim(` ${tail} ──`);
  }

  /**
   * One finding: a numbered location line, the claim, the evidence, the fix.
   *
   * The number is how a finding is referred to afterwards — "#3 is
   * intentional" has to mean the same thing here and in a PR comment — so it
   * sits in the margin where it can be found without reading.
   */
  private _finding(finding: Finding, n: number): string[] {
    const gutter = `${n}`.padStart(2);
    const indent = ' '.repeat(6);
    const body = this._width - indent.length;
    const lines: string[] = [];

    lines.push(
      `  ${this._palette.bold(gutter)}  ${this._palette.path(`${finding.path}:${finding.line}`)}`,
      `${indent}${this._palette.bold(finding.title)}`,
      '',
    );

    for (const line of wrap(finding.body.trim(), body)) lines.push(line ? indent + line : '');

    for (const cited of finding.evidence) {
      lines.push('', `${indent}${this._palette.dim(`${cited.path}:${cited.line}`)}`);
      for (const snippet of cited.snippet.replace(/\t/g, '  ').split('\n')) {
        lines.push(`${indent}${this._palette.dim('│ ')}${snippet.trimEnd()}`);
      }
    }

    if (finding.suggestion) {
      lines.push('');
      const wrapped = wrap(finding.suggestion.trim(), body - 5);
      wrapped.forEach((line, i) => {
        lines.push(line ? `${indent}${i === 0 ? this._palette.good('fix  ') : '     '}${line}` : '');
      });
    }

    // The fingerprint is shown because it is the finding's name across runs.
    // When P3 starts suppressing what has already been answered, a fingerprint
    // that moved is the first thing anyone will want to see.
    lines.push('');
    const meta = `${finding.category} · confidence ${finding.confidence.toFixed(2)} · ${finding.id}`;
    for (const line of wrap(meta, body)) lines.push(`${indent}${this._palette.dim(line)}`);
    return lines;
  }

  /**
   * One line on the second pass, or nothing when there was not one.
   *
   * A pass that failed says so here rather than in `stopped`, which is about
   * the review. The two failures mean different things: a stopped review has
   * findings it never looked for, while a stopped refute pass has findings it
   * never argued with — the first is a gap in the answer, the second is only
   * a second opinion that did not arrive.
   */
  /**
   * One line on the confidence floor, or nothing when it withheld nothing.
   *
   * Silent when the floor is 0 or everything cleared it — a row saying "0
   * withheld" on every clean review is noise, and the floor is a number the
   * user set, so they already know it is there.
   */
  private _withheld(withheld: RunFooter['withheld']): string {
    if (!withheld?.count) return '';
    const findings = `${withheld.count} finding${withheld.count === 1 ? '' : 's'}`;
    return `${findings} below the ${withheld.floor.toFixed(2)} confidence floor · listed above`;
  }

  /**
   * One line on what a re-review held back, or nothing when it held back nothing.
   *
   * Its own line rather than folded into `withheld`: the two are different
   * bars, and a reader who set one floor would read the other's count as
   * findings below the number they chose.
   */
  private _heldBack(held: RunFooter['heldBack']): string {
    if (!held?.count) return '';
    const findings = `${held.count} new finding${held.count === 1 ? '' : 's'}`;
    // Short enough to stay on one line: the row label already says what held
    // them back, and the `continued` row says the run was a re-review.
    return `${findings} · low, nit, or below ${held.floor.toFixed(2)} · listed above`;
  }

  private _refuted(refuted: RunFooter['refuted']): string {
    if (!refuted) return '';
    const total = refuted.dropped + refuted.kept;
    // An empty review has nothing for a second pass to argue with, and no
    // call was made. "kept all 0" reads as a pass that did some work.
    // Said beside the result rather than folded into it: a continuation's
    // carried findings were never put to this pass, so they are neither kept
    // nor dropped by it.
    const carried = refuted.carried ? [`${refuted.carried} from the last review not re-checked`] : [];
    if (total === 0 && !refuted.stopped) {
      return carried.length ? ['nothing new to check', ...carried].join(' · ') : 'nothing to rule on';
    }
    // The detail already reads as "it …", so it needs no prefix — one would
    // have produced "did not finish · the review itself did not finish" on
    // the pass that never started. Joined on the footer's own separator so a
    // narrow terminal folds between facts rather than through one.
    if (refuted.stopped) return [refuted.stopped, 'nothing dropped'].join(' · ');
    if (refuted.dropped === 0) return [`a second pass kept all ${total}`, ...carried].join(' · ');
    return [`a second pass dropped ${refuted.dropped} of ${total}`, 'listed above', ...carried].join(' · ');
  }

  private _footer(f: RunFooter, verdict: Verdict): string[] {
    const cached = f.cachedTokens ? ` (${f.cachedTokens.toLocaleString()} cached)` : '';
    const tokens = `${f.inputTokens.toLocaleString()} in${cached} / ${f.outputTokens.toLocaleString()} out`;
    // Absent rather than zero when the server reported no cost accounting —
    // a displayed $0.0000 would read as "this was free". Labelled, because the
    // SDK prices every run at API rates, and on a subscription login that is
    // what the run would have cost rather than what anyone paid.
    const cost = f.cost !== undefined ? `$${f.cost.toFixed(4)} at API prices` : 'cost unreported';
    const rows: Array<[string, string]> = [
      // Repeated from the banner, which has scrolled out of sight by the time
      // a long report reaches its footer — and the footer is what gets pasted.
      ['verdict', verdict.label],
      ['coverage', f.coverage],
      // Beside coverage, because the pair is what the review had in front of
      // it: the code it opened, and what it already knew.
      ['recalled', f.recalled ?? ''],
      [
        'run',
        [
          // Effort beside the model that spent it: the two together are what
          // a cost or a depth of reading has to be read against.
          f.effort ? `${f.model} · ${f.effort} effort` : f.model,
          `${f.modelCalls} call(s)`,
          tokens,
          cost,
          `${(f.durationMs / 1000).toFixed(1)}s`,
        ].join(' · '),
      ],
      // Only when it did stop, and above `reported` — what a review is worth
      // depends first on whether it finished.
      ['stopped', f.stopped ?? ''],
      // Before `refuted`, because it happens first: the floor is the reviewer's
      // bar on its own output, and the pass is a second opinion on what clears it.
      ['withheld', this._withheld(f.withheld)],
      ['held back', this._heldBack(f.heldBack)],
      ['refuted', this._refuted(f.refuted)],
      [
        'reported',
        `via ${
          f.channel === 'structured'
            ? 'the review schema'
            : f.channel === 'none'
              ? 'nothing — the run stopped before it reported'
              : 'recovered prose'
        }${
          // A run that was sent back and still came up short read what it read
          // under protest. That is worth knowing before trusting the verdict.
          f.nudges ? ` · sent back ${f.nudges === 1 ? 'once' : `${f.nudges} times`} for coverage` : ''
        }`,
      ],
      ['reviewed', `${f.base} ${f.baseSha.slice(0, 8)} → ${f.head}`],
      ['continued', f.continued ?? ''],
      // Last, and a whole path: it is the one line here meant to be copied
      // rather than read, so it is not folded into the run line beside the
      // numbers.
      ['saved', f.saved ?? ''],
    ].filter(([, value]) => value !== '') as Array<[string, string]>;
    // Wrapped with a hanging indent like everything else: the run line is the
    // longest thing Weigh prints, and a terminal narrower than it would fold
    // it mid-number where the label column gives no clue what it belongs to.
    const gutter = 11;
    return rows.flatMap(([label, value]) => {
      const lines = value.includes(' · ')
        ? packSegments(value.split(' · '), this._width - gutter)
        : wrap(value, this._width - gutter);
      return lines.map((line, i) => this._palette.dim(`${(i === 0 ? label : '').padEnd(gutter)}${line}`));
    });
  }
}
