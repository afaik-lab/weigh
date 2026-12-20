// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Finding, Severity, Suppression } from '../findings.js';
import { Reconciliation } from '../reconcile/index.js';
import type { StoredReview } from '../record/index.js';
import { FooterRows } from './footer-rows.js';
import type { Locator } from './locator.js';
import { MarkdownText } from './markdown-text.js';
import { PlainLocator } from './plain-locator.js';
import type { ReconciledView } from './reconciled-view.js';
import type { ReviewFormat } from './review-format.js';
import { ReviewView } from './review-view.js';

/** What a section of the markdown holds, so a later size limit can choose what to drop. */
export type MarkdownSectionKind =
  | 'banner'
  | 'summary'
  | 'headline'
  | 'index'
  | 'severity'
  | 'finding'
  | 'suppressed'
  | 'reconciled'
  | 'footer';

export interface MarkdownSection {
  kind: MarkdownSectionKind;
  text: string;
}

/**
 * The review as markdown: for a pull request, an issue, or a file.
 *
 * Nothing here knows a width or a colour. A page is read at whatever width the
 * reader has, so nothing is wrapped, padded or cut to fit. What the terminal
 * says with colour is said with words, and what the terminal leaves to the
 * bottom of a long report goes in a `<details>` block a reader can open.
 *
 * Built in sections rather than one string. A comment on a pull request has a
 * size limit, and when a review is over it the sections are what can be
 * dropped, from the bottom up, without breaking the markdown.
 */
export class MarkdownFormat implements ReviewFormat {
  constructor(private readonly _locator: Locator = new PlainLocator()) {}

  render(review: StoredReview): string {
    return this.sections(ReviewView.of(review))
      .map((s) => s.text)
      .join('\n\n')
      .concat('\n');
  }

  /** The review in order, one section per thing a reader might skip. */
  sections(view: ReviewView): MarkdownSection[] {
    const sections: MarkdownSection[] = [{ kind: 'banner', text: this._banner(view) }];

    if (view.summary.trim()) sections.push({ kind: 'summary', text: this._summary(view) });

    if (view.numbered.length === 0) {
      sections.push({ kind: 'headline', text: 'No findings.' });
    } else {
      // The first finding is the most severe by construction, and a reader
      // who stops after one line should be looking at the right one.
      const [n, first] = view.numbered[0]!;
      sections.push({ kind: 'headline', text: this._headline(first, n) });
      // An index earns its space once there is more than one thing to index.
      if (view.numbered.length > 1) sections.push({ kind: 'index', text: this._index(view) });
      for (const [severity, findings] of view.groups) {
        sections.push({ kind: 'severity', text: this._severityHeading(severity, findings.length) });
        for (const finding of findings) {
          sections.push({ kind: 'finding', text: this._finding(finding, view.numberOf(finding)) });
        }
      }
    }

    if (view.suppressed.length) sections.push({ kind: 'suppressed', text: this._suppressed(view.suppressed) });
    if (view.reconciled) sections.push({ kind: 'reconciled', text: this._reconciled(view.reconciled) });
    sections.push({ kind: 'footer', text: this._footer(view) });
    return sections;
  }

  /** `**BLOCK** · 1 high, 2 medium`, and what qualifies it. */
  private _banner(view: ReviewView): string {
    const lines = [`**${view.verdict.label}** · ${MarkdownText.line(view.counts())}`];
    const notes = view.verdictNotes();
    if (notes.length) lines.push('', ...notes.map((note) => `- ${MarkdownText.line(note)}`));
    return lines.join('\n');
  }

  private _summary(view: ReviewView): string {
    const note = view.summaryNote();
    const summary = MarkdownText.prose(view.summary);
    if (!note) return summary;
    return `${summary}\n\n*${note}*`;
  }

  private _headline(finding: Finding, n: number): string {
    return `**#${n} ${MarkdownText.line(finding.title)}** · ${this._locator.at(finding.path, finding.line)}`;
  }

  /** Every finding in one table, before any of them is argued. */
  private _index(view: ReviewView): string {
    const rows = view.numbered.map(
      ([n, f]) =>
        `| ${n} | ${f.severity} | ${this._locator.at(f.path, f.line).replace(/\|/g, '\\|')} | ${MarkdownText.cell(f.title)} |`,
    );
    return ['| # | severity | location | finding |', '| --: | --- | --- | --- |', ...rows].join('\n');
  }

  private _severityHeading(severity: Severity, count: number): string {
    return `### ${severity} · ${count} finding${count === 1 ? '' : 's'}`;
  }

  /**
   * One finding: its number and claim, where it is, the argument, the evidence, the fix.
   *
   * The number leads the heading because it is how the finding is referred to
   * afterwards: "#3 is intentional" has to mean the same here as in the
   * terminal.
   */
  private _finding(finding: Finding, n: number): string {
    const parts = [
      `#### ${n}. ${MarkdownText.line(finding.title)}`,
      this._locator.at(finding.path, finding.line),
      MarkdownText.prose(finding.body),
    ];
    for (const cited of finding.evidence) {
      parts.push(`${this._locator.at(cited.path, cited.line)}\n\n${MarkdownText.fence(cited.snippet)}`);
    }
    if (finding.suggestion) parts.push(`**Fix:** ${MarkdownText.prose(finding.suggestion)}`);
    // The fingerprint is the finding's name across runs, and the thing anyone
    // arguing with it later will quote.
    const meta = `${finding.category} · confidence ${finding.confidence.toFixed(2)} · ${MarkdownText.code(finding.id)}`;
    parts.push(`<sub>${meta}</sub>`);
    return parts.join('\n\n');
  }

  /**
   * What was not reported, closed by default.
   *
   * Shown, because a finding that vanishes between the review and the report
   * is indistinguishable from one never written. Closed, because these are
   * being accounted for, not reported.
   */
  private _suppressed(suppressed: readonly Suppression[]): string {
    const items = suppressed.map(({ finding, ground, reason }) => {
      const head = `${this._locator.at(finding.path, finding.line)} ${MarkdownText.line(finding.title)}`;
      const why = `${ground} · ${MarkdownText.code(finding.id)} · ${MarkdownText.line(reason ?? 'No reason given.')}`;
      return `- ${head}<br>${why}`;
    });
    return this._details(`${suppressed.length} not reported`, items.join('\n'));
  }

  /** This review against the last one, each status with the reason a reader can check it against. */
  private _reconciled(reconciled: ReconciledView): string {
    const heading = `### Since the last review · ${reconciled.describe()}`;
    if (reconciled.lines.length === 0) return `${heading}\n\n${reconciled.nothingBefore()}`;
    const items = reconciled.lines.map((line) => {
      const pointer = line.pointer ? ` → #${line.pointer}` : '';
      const where = this._locator.at(line.path, line.line);
      const title = MarkdownText.line(line.title);
      return `- **${Reconciliation.label(line.status)}** · ${where} ${title}${pointer}<br>${MarkdownText.line(line.reason)}`;
    });
    return `${heading}\n\n${items.join('\n')}`;
  }

  /**
   * The run, closed by default: the verdict above is what a reader acts on.
   *
   * The review's id replaces the path it was saved to. A local path means
   * nothing on a page someone else reads, and it names the reviewer's home
   * directory.
   */
  private _footer(view: ReviewView): string {
    const rows = new FooterRows(view.footer, view.verdict).rows().filter(([label]) => label !== 'saved');
    if (view.id) rows.push(['review', MarkdownText.code(view.id)]);
    const items = rows.map(([label, value]) => {
      const text = label === 'review' ? value : MarkdownText.line(value);
      return `- **${label}** ${text}`;
    });
    return this._details('Run details', items.join('\n'));
  }

  /** A closed section. The blank line after the summary is what lets markdown render inside it. */
  private _details(summary: string, body: string): string {
    return `<details>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`;
  }
}
