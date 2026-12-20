// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Verdict } from '../findings.js';

export interface RunFooter {
  coverage: string;
  /** Changed files opened, over changed files. Qualifies the recommendation. */
  coverageRatio: number;
  model: string;
  /** How the findings arrived. Absent on a record that did not say. */
  channel?: string;
  /** Reasoning depth the run was given. */
  effort?: string;
  /** Why the run stopped early, when it did. */
  stopped?: string;
  /** Times the run was sent back for reading too little. Absent means none. */
  nudges?: number;
  /** Findings the confidence floor withheld, when it withheld any. The floor is absent on an older record. */
  withheld?: { count: number; floor?: number };
  /** New findings a re-review held back, when it held any. The floor is absent on an older record. */
  heldBack?: { count: number; floor?: number };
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

/** How each named channel reads in the footer. */
const CHANNELS: Record<string, string> = {
  structured: 'the review schema',
  none: 'nothing — the run stopped before it reported',
};

/**
 * The footer's rows: a label and what it says, in the order they are printed.
 *
 * One place for the wording, so the terminal and markdown footers say the
 * same thing. Each format decides how a row is laid out — folded to a width,
 * or a line in a list — but not what it says.
 */
export class FooterRows {
  constructor(
    private readonly _footer: RunFooter,
    private readonly _verdict: Verdict,
  ) {}

  /** Every row that applies. A row with nothing to say is left out. */
  rows(): Array<[string, string]> {
    const f = this._footer;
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
      ['verdict', this._verdict.label],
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
      ['reported', this._reported(f)],
      ['reviewed', `${f.base} ${f.baseSha.slice(0, 8)} → ${f.head}`],
      ['continued', f.continued ?? ''],
      // Last, and a whole path: it is the one line here meant to be copied
      // rather than read, so it is not folded into the run line beside the
      // numbers.
      ['saved', f.saved ?? ''],
    ];
    return rows.filter(([, value]) => value !== '');
  }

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
    const floor = withheld.floor === undefined ? 'the' : `the ${withheld.floor.toFixed(2)}`;
    return `${findings} below ${floor} confidence floor · listed above`;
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
    const floor = held.floor === undefined ? 'the floor' : held.floor.toFixed(2);
    return `${findings} · low, nit, or below ${floor} · listed above`;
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

  /** How the findings arrived, or nothing when the record did not say. */
  private _reported(f: RunFooter): string {
    if (!f.channel) return '';
    // Any other channel is prose the findings were recovered from.
    const via = Object.hasOwn(CHANNELS, f.channel) ? CHANNELS[f.channel]! : 'recovered prose';
    // A run that was sent back and still came up short read what it read
    // under protest. That is worth knowing before trusting the verdict.
    if (!f.nudges) return `via ${via}`;
    const times = f.nudges === 1 ? 'once' : `${f.nudges} times`;
    return `via ${via} · sent back ${times} for coverage`;
  }
}
