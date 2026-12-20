// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Finding, Severity, Suppression, Verdict, VerdictLevel } from '../findings.js';
import { Reconciliation, type ReconciledStatus } from '../reconcile/index.js';
import type { StoredReview } from '../record/index.js';
import type { Locator } from './locator.js';
import { MarkdownText } from './markdown-text.js';
import { PlainLocator } from './plain-locator.js';
import type { ReconciledView } from './reconciled-view.js';
import type { ReviewFormat } from './review-format.js';
import type { CoverageFiles } from './review-view.js';
import { ReviewView } from './review-view.js';
import type { RunDetails } from './run-details.js';

/** What a section of the markdown holds, so a later size limit can choose what to drop. */
export type MarkdownSectionKind =
  | 'banner'
  | 'summary'
  | 'finding'
  | 'reconciled'
  | 'suppressed'
  | 'coverage'
  | 'details';

export interface MarkdownSection {
  kind: MarkdownSectionKind;
  text: string;
}

/**
 * The verdict, with the colour the panel gives it said as an emoji.
 *
 * A page has no colour of its own, and an emoji is the one mark every
 * markdown reader draws the same.
 */
const VERDICTS: Record<VerdictLevel, string> = {
  approve: '🟢 Approve',
  needs_work: '🟡 Needs work',
  block: '🔴 Block',
};
const INCOMPLETE = '⚪ Incomplete';

/** Severity tones: red for the ones to fix, yellow for medium, grey below. */
const SEVERITIES: Record<Severity, string> = {
  critical: '🔴',
  high: '🔴',
  medium: '🟡',
  low: '⚪',
  nit: '⚪',
};

/** The panel's tones for what became of an earlier finding. */
const STATUSES: Record<ReconciledStatus, string> = {
  open: '🟡',
  superseded: '🟣',
  fixed: '🟢',
  unverified: '⚪',
  answered: '⚪',
};

/** The fence language for a file extension, so a page can colour the snippet. */
const LANGUAGES: Record<string, string> = {
  ts: 'ts',
  tsx: 'tsx',
  mts: 'ts',
  cts: 'ts',
  js: 'js',
  jsx: 'jsx',
  mjs: 'js',
  cjs: 'js',
  json: 'json',
  md: 'md',
  py: 'python',
  go: 'go',
  rs: 'rust',
  rb: 'ruby',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  sql: 'sql',
  sh: 'sh',
  yml: 'yaml',
  yaml: 'yaml',
  css: 'css',
  html: 'html',
};

/**
 * The review's time, the same for every reader wherever they are.
 *
 * Date and time are formatted apart and joined here: how a runtime joins them
 * itself ("," or " at ") depends on the ICU data it ships with.
 */
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const HOUR = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });

/**
 * The review as markdown: for an issue, a file, or anywhere markdown is read.
 *
 * Laid out like the Weigh panel in Orca: the verdict, the summary, each finding
 * with its severity and claim, then what changed since the last review, what
 * was not reported, what was read, and the run.
 *
 * Plain CommonMark with GFM tables and fences, and no HTML. A renderer that
 * draws HTML would draw a closed section, but one that does not prints the
 * tags, and so does a reader of the raw text. So everything here is open, and
 * reads the same rendered or not.
 *
 * Nothing here knows a width or a colour. A page is read at whatever width the
 * reader has, so nothing is wrapped, padded or cut to fit.
 *
 * Built in sections rather than one string. A comment has a size limit, and
 * when a review is over it the sections are what can be dropped, from the
 * bottom up, without breaking the markdown.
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
    // Most severe first by construction, so a reader who stops after one
    // finding has read the right one.
    for (const [n, finding] of view.numbered) sections.push({ kind: 'finding', text: this._finding(finding, n) });
    if (view.reconciled) sections.push({ kind: 'reconciled', text: this._reconciled(view.reconciled) });
    if (view.suppressed.length) sections.push({ kind: 'suppressed', text: this._suppressed(view.suppressed) });
    if (view.files && this._changed(view.files)) {
      sections.push({ kind: 'coverage', text: this._coverage(view.files) });
    }
    if (view.details) sections.push({ kind: 'details', text: this._details(view.details) });
    return sections;
  }

  /** `🟡 Needs work · 2 findings · Dec 16, 2026, 17:45 UTC`, and what qualifies it. */
  private _banner(view: ReviewView): string {
    const parts = [this._verdict(view.verdict), this._count(view)];
    if (view.at) parts.push(this._when(view.at));
    const lines = [`### ${parts.join(' · ')}`];
    const notes = view.verdictNotes(view.files && this._read(view.files));
    if (notes.length) lines.push('', ...notes.map((note) => `- ${MarkdownText.line(note)}`));
    return lines.join('\n');
  }

  private _verdict(verdict: Verdict): string {
    if (!verdict.complete) return INCOMPLETE;
    return VERDICTS[verdict.level];
  }

  /** How many findings, or what an empty review may claim. */
  private _count(view: ReviewView): string {
    const n = view.numbered.length;
    if (n === 0) return view.counts();
    return `${n} finding${n === 1 ? '' : 's'}`;
  }

  /** A record from elsewhere may hold any string; only a real time is printed. */
  private _when(at: string): string {
    const time = new Date(at);
    if (Number.isNaN(time.getTime())) return MarkdownText.line(at);
    return `${DAY.format(time)}, ${HOUR.format(time)} UTC`;
  }

  /** The summary as a quote, so it reads apart from the findings it is about. */
  private _summary(view: ReviewView): string {
    const parts = ['**Summary**', MarkdownText.prose(view.summary)];
    const note = view.summaryNote();
    if (note) parts.push(`*${note}*`);
    return this._quote(parts.join('\n\n'));
  }

  /**
   * One finding: its number, severity and claim, where it is, the argument,
   * the evidence, the fix.
   *
   * The number leads because it is how the finding is referred to afterwards:
   * "#3 is intentional" has to mean the same here as in the terminal.
   */
  private _finding(finding: Finding, n: number): string {
    const meta = [
      `**${MarkdownText.number(n)}**`,
      `${SEVERITIES[finding.severity]} **${finding.severity}**`,
      MarkdownText.line(finding.category),
      `${Math.round(finding.confidence * 100)}% confidence`,
    ].join(' · ');
    // A backslash before the line break keeps the claim under its number
    // rather than in a paragraph of its own.
    const parts = ['---', `${meta}\\\n**${MarkdownText.line(finding.title)}**`];
    // The evidence names its own place, so the finding's is said only when no snippet already does.
    const cited = finding.evidence.some((e) => e.path === finding.path && e.line === finding.line);
    if (!cited) parts.push(this._locator.at(finding.path, finding.line));
    parts.push(MarkdownText.prose(finding.body));
    for (const e of finding.evidence) {
      parts.push(`${this._locator.at(e.path, e.line)}\n\n${MarkdownText.fence(e.snippet, this._language(e.path))}`);
    }
    if (finding.suggestion) {
      parts.push(this._quote(`💡 **Suggestion**\n\n${MarkdownText.prose(finding.suggestion)}`));
    }
    // The fingerprint is the finding's name across runs, and the thing anyone
    // arguing with it later will quote.
    parts.push(`id ${MarkdownText.code(finding.id)}`);
    return parts.filter(Boolean).join('\n\n');
  }

  /** This review against the last one, each status with the reason a reader can check it against. */
  private _reconciled(reconciled: ReconciledView): string {
    const head = [`### Earlier findings (${reconciled.lines.length})`, this._compared(reconciled)];
    if (reconciled.lines.length === 0) return [...head, reconciled.nothingBefore()].join('\n\n');
    const items = reconciled.lines.map((line) => {
      const pointer = line.pointer ? ` → ${MarkdownText.number(line.pointer)}` : '';
      const label = `${STATUSES[line.status]} **${Reconciliation.label(line.status)}**`;
      const where = this._locator.at(line.path, line.line);
      return `- ${label} · ${where} ${MarkdownText.line(line.title)}${pointer}\\\n  ${MarkdownText.line(line.reason)}`;
    });
    return [...head, items.join('\n')].join('\n\n');
  }

  /** Which review this one was set against, and what it was shown of the code since. */
  private _compared(reconciled: ReconciledView): string {
    const parts = [`Compared with review ${MarkdownText.code(reconciled.against)}`];
    // A re-review is at the same commit, so "changes since" would name the
    // commit it was already at. What it was shown instead is the rulings.
    if (reconciled.rulings) {
      parts.push(`re-reviewed for ${reconciled.rulings} ruling(s) recorded since`);
    } else if (reconciled.since) {
      parts.push(`shown changes since ${MarkdownText.code(reconciled.since.slice(0, 8))}`);
    }
    parts.push(reconciled.describe());
    return `${parts.join(' · ')}.`;
  }

  /**
   * What was not reported.
   *
   * Shown, because a finding that vanishes between the review and the report
   * is indistinguishable from one never written. Last among the findings,
   * because these are being accounted for, not reported.
   */
  private _suppressed(suppressed: readonly Suppression[]): string {
    const items = suppressed.map(({ finding, ground, reason }) => {
      const head = `${this._locator.at(finding.path, finding.line)} ${MarkdownText.line(finding.title)}`;
      const why = `${ground} · ${MarkdownText.code(finding.id)} · ${MarkdownText.line(reason ?? 'No reason given.')}`;
      return `- ${head}\\\n  ${why}`;
    });
    return `### Not reported (${suppressed.length})\n\n${items.join('\n')}`;
  }

  private _changed(files: CoverageFiles): number {
    return files.opened.length + files.unopened.length;
  }

  /**
   * How much was read, and which files were not, each path as code.
   *
   * As code because a path is not prose: `__init__.py` in plain text renders
   * as a bold `init`, and the name on the page is no longer the file's.
   */
  private _read(files: CoverageFiles): string {
    if (files.unopened.length === 0) return files.read;
    return `${files.read} · unread: ${files.unopened.map((path) => MarkdownText.code(path)).join(', ')}`;
  }

  /**
   * What the review read. The files it skipped come first: they are where a finding could still be.
   *
   * The sentence gives the count alone. The lists below name every file, as code.
   */
  private _coverage(files: CoverageFiles): string {
    const said = MarkdownText.line(files.read);
    const parts = ['### Coverage', `${said.charAt(0).toUpperCase()}${said.slice(1)}.`];
    if (files.unopened.length) parts.push(this._files('Not opened', files.unopened));
    if (files.opened.length) parts.push(this._files('Opened', files.opened));
    return parts.join('\n\n');
  }

  private _files(label: string, paths: readonly string[]): string {
    const items = paths.map((path) => `- ${MarkdownText.code(path)}`);
    return `**${label} (${paths.length})**\n\n${items.join('\n')}`;
  }

  /**
   * The run, as a table of facts.
   *
   * The review's id stands in for the path it was saved to. A local path means
   * nothing on a page someone else reads, and it names the reviewer's home
   * directory.
   */
  private _details(details: RunDetails): string {
    const rows = details.rows().map(({ label, value, code }) => {
      const cell = code ? MarkdownText.pipes(MarkdownText.code(value)) : MarkdownText.cell(value);
      return `| ${label} | ${cell} |`;
    });
    return ['### Run details', ['| Detail | Value |', '| --- | --- |', ...rows].join('\n')].join('\n\n');
  }

  /** `text` as a block quote, blank lines included, so its paragraphs stay inside it. */
  private _quote(text: string): string {
    return text
      .split('\n')
      .map((line) => (line ? `> ${line}` : '>'))
      .join('\n');
  }

  /** The fence language for `path`, or none when its extension is not one a page colours. */
  private _language(path: string): string {
    const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
    if (!path.includes('.') || !Object.hasOwn(LANGUAGES, extension)) return '';
    return LANGUAGES[extension]!;
  }
}
