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
import type { Finding, Severity, Suppression, Verdict } from '../findings.js';
import { Reconciliation } from '../reconcile/index.js';
import { FooterRows, type RunFooter } from './footer-rows.js';
import { ellipsise, packSegments, wrap } from './layout.js';
import { Palette } from './palette.js';
import type { ReconciledLine, ReconciledView } from './reconciled-view.js';
import type { ReviewView } from './review-view.js';

/** Widest line we will produce, regardless of how wide the terminal is. */
const MAX_WIDTH = 96;
const MIN_WIDTH = 48;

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

  review(view: ReviewView): string {
    // Numbered once, by the view, so the index and the detail below cannot
    // disagree about which finding is #3.
    const { summary, groups, verdict, footer, suppressed, reconciled, numbered } = view;
    const out: string[] = [this._banner(view), ''];

    if (summary.trim()) {
      out.push(...wrap(summary.trim(), this._width));
      const note = view.summaryNote();
      if (note) out.push(this._palette.dim(note));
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
          out.push(...this._finding(finding, view.numberOf(finding)), '');
        }
      }
    }

    if (suppressed.length) out.push(...this._suppressed(suppressed), '');
    if (reconciled) out.push(...this._reconciled(reconciled), '');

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
  private _reconciled(reconciled: ReconciledView): string[] {
    const indent = '  ';
    const label = Reconciliation.labelWidth;
    const gutter = indent.length + label + 2;
    const outcomes = reconciled.lines;
    const lines = [this._heading('since the last review', reconciled.describe()), ''];

    if (outcomes.length === 0) {
      const said = reconciled.nothingBefore();
      for (const line of wrap(said, this._width - indent.length)) {
        lines.push(indent + this._palette.dim(line));
      }
      return lines;
    }

    // Sized to the paths it actually holds, not to the widest one allowed. A
    // fixed column pads a short path out to 34 and charges the title for it.
    const locationWidth = Math.min(
      34,
      Math.max(...outcomes.map((o) => `${o.path}:${o.line}`.length)),
    );

    for (const outcome of outcomes) {
      const pointer = outcome.pointer ? `  → #${outcome.pointer}` : '';
      const where = ellipsise(`${outcome.path}:${outcome.line}`, locationWidth, 'tail');
      const title = ellipsise(outcome.title, Math.max(8, this._width - gutter - locationWidth - 2 - pointer.length));
      lines.push(
        indent +
          this._status(outcome, Reconciliation.label(outcome.status).padEnd(label)) +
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

  /**
   * A status, coloured by what it means for the reader.
   *
   * A fix is good news and reads as it. Anything still standing is painted by
   * the finding's own severity, because that is what it costs to leave. An
   * `unverified` is dim: it is the absence of an answer, and colouring it would
   * give it a weight it has not earned. An `answered` is dim too: it is out of
   * the report, but nothing was fixed, so it is not good news either. A line
   * from an older record with no severity is dim rather than painted a guess.
   */
  private _status(outcome: ReconciledLine, text: string): string {
    if (outcome.status === 'fixed') return this._palette.good(text);
    if (outcome.status === 'unverified' || outcome.status === 'answered') return this._palette.dim(text);
    if (!outcome.severity) return this._palette.dim(text);
    return this._palette.severity(outcome.severity, text);
  }

  /** `BLOCK · 1 high, 2 medium` — the recommendation, and what it rests on. */
  private _banner(view: ReviewView): string {
    const { verdict } = view;
    // Painted by level normally, and as a warning when the run did not finish
    // — an unfinished review coloured green is the mistake this guards.
    const head = verdict.complete
      ? this._palette.verdict(verdict.level, verdict.label)
      : this._palette.verdict('needs_work', verdict.label);
    const lines = [`${head}  ${this._palette.dim(view.counts())}`];
    for (const note of view.verdictNotes()) lines.push(this._palette.dim(`  ${note}`));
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


  private _footer(f: RunFooter, verdict: Verdict): string[] {
    // Wrapped with a hanging indent like everything else: the run line is the
    // longest thing Weigh prints, and a terminal narrower than it would fold
    // it mid-number where the label column gives no clue what it belongs to.
    const gutter = 11;
    return new FooterRows(f, verdict).rows().flatMap(([label, value]) => {
      const lines = value.includes(' · ')
        ? packSegments(value.split(' · '), this._width - gutter)
        : wrap(value, this._width - gutter);
      return lines.map((line, i) => this._palette.dim(`${(i === 0 ? label : '').padEnd(gutter)}${line}`));
    });
  }
}
