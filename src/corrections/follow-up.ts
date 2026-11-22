// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CORRECTION_LABELS, LABEL_RULES, type CorrectionLabel } from './schema.js';

/** Which finding a ruling is about: the number the report printed, or its id. */
export type FindingRef = { number: number } | { fingerprint: string };

/** One ruling, as it was typed. */
export interface Attribution {
  ref: FindingRef;
  label: CorrectionLabel;
  /** The human's own words, minus the reference and the label. */
  reason?: string;
  /** `path` or `path:line` tokens in the words. Checked by the caller. */
  citations: string[];
}

/**
 * The ways people say each of the five things.
 *
 * Deliberately a list of phrases rather than a model call. The grammar has to
 * read the same in a terminal and in a PR comment — one mental model, says the
 * design — and a classifier that is right most of the time is the wrong shape
 * for an input whose job is to silence findings. What it cannot parse it
 * refuses, which is a failure anyone can see and retype.
 *
 * Longest first, because `correct` sits inside `not correct` and the shorter
 * phrase would otherwise claim the match and invert the meaning.
 */
const PHRASES: Array<[string, CorrectionLabel]> = (
  [
    ['incorrect', 'incorrect'],
    ['not correct', 'incorrect'],
    ['misread', 'incorrect'],
    ['misreading', 'incorrect'],
    ['false positive', 'incorrect'],
    ['not true', 'incorrect'],
    ['mistaken', 'incorrect'],
    ['wrong', 'incorrect'],

    ['intentional', 'intentional'],
    ['intended', 'intentional'],
    ['deliberate', 'intentional'],
    ['by design', 'intentional'],
    ['on purpose', 'intentional'],
    ['house style', 'intentional'],
    ['how we do it', 'intentional'],

    ["won't fix", 'wont-fix'],
    ['wont fix', 'wont-fix'],
    ['wont-fix', 'wont-fix'],
    ["won't-fix", 'wont-fix'],
    ['not fixing', 'wont-fix'],
    ['deprioritised', 'wont-fix'],
    ['deprioritized', 'wont-fix'],

    ['out of scope', 'out-of-scope'],
    ['out-of-scope', 'out-of-scope'],
    ['not this change', 'out-of-scope'],
    ['not in this change', 'out-of-scope'],
    ['another change', 'out-of-scope'],

    ['confirmed', 'confirmed'],
    ['correct', 'confirmed'],
    ['agreed', 'confirmed'],
    ['agree', 'confirmed'],
    ['good catch', 'confirmed'],
    ['valid', 'confirmed'],
    ['will fix', 'confirmed'],
  ] as Array<[string, CorrectionLabel]>
).sort((a, b) => b[0].length - a[0].length);

/**
 * The same phrases as whole words.
 *
 * Whole words because a substring search reads `valid` out of "we validate at
 * the edge" and `intended` out of "unintended", which is a reason being read
 * as a second label — or as the opposite one.
 */
const MATCHERS: Array<{ rx: RegExp; label: CorrectionLabel }> = PHRASES.map(([phrase, label]) => ({
  rx: new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
  label,
}));

/** `#3`, or a fingerprint typed out in full. */
const MARKER = /#(\d+)\b|\b([0-9a-f]{16})\b/g;

/** Connectives between a reference and the words that follow it. */
const FILLER = /^(?:is|are|was|were|it|this|that|that's|it's|looks|seems|but|and|so|because|since|as)\b/i;

/**
 * A message answering a review.
 *
 * `nimbus answer "#3 is intentional, we validate at the edge"` — and `#3` only
 * means something beside the review that printed it, which is why the number is
 * carried as a reference to be resolved rather than as an index into anything
 * this class can see.
 *
 * Pure text in, structure out. No filesystem, no store, no review: the same
 * parse has to serve a PR comment when that arrives, and the thing that
 * differs between the two is where the review comes from, not the grammar.
 */
export class FollowUp {
  private constructor(readonly attributions: readonly Attribution[]) {}

  /**
   * Reads a message, or says why it cannot be read.
   *
   * All or nothing. A message that rules on three findings and misspells one
   * label records none of them, because a partial record of what someone said
   * is worse than no record: they would have to read the ledger to find out
   * which half landed.
   */
  static parse(text: string): FollowUp {
    const message = text.trim();
    if (!message) throw new Error('Nothing to record. Say which finding, and what about it.');

    const markers = [...message.matchAll(MARKER)];
    if (markers.length === 0) {
      throw new Error(
        `Say which finding: ${FollowUp.example()}. Numbers are the ones the review printed.`,
      );
    }

    const attributions = markers.map((marker, i) => {
      const ref: FindingRef = marker[1] ? { number: Number(marker[1]) } : { fingerprint: marker[2]! };
      // One reference means the whole message is about it, whatever order the
      // words came in — "intentional, #3" is as clear as "#3 is intentional".
      // Several, and each one owns the words up to the next reference.
      const start = marker.index + marker[0].length;
      const words =
        markers.length === 1
          ? message.replace(marker[0], ' ')
          : message.slice(start, markers[i + 1]?.index ?? message.length);
      return FollowUp._attribute(ref, words);
    });

    return new FollowUp(attributions);
  }

  /** What a message looks like, for a refusal that has to teach the grammar. */
  static example(): string {
    return '#3 is intentional';
  }

  /** The vocabulary, one label per line, for the same refusals. */
  static vocabulary(): string[] {
    return CORRECTION_LABELS.map((label) => `${label.padEnd(13)} ${LABEL_RULES[label].means}`);
  }

  get isEmpty(): boolean {
    return this.attributions.length === 0;
  }

  private static _attribute(ref: FindingRef, words: string): Attribution {
    const found = FollowUp._labels(words);
    const where = 'number' in ref ? `#${ref.number}` : ref.fingerprint;

    if (found.length === 0) {
      throw new Error(
        `I cannot tell what you are saying about ${where}. One of:\n${FollowUp.vocabulary()
          .map((line) => `  ${line}`)
          .join('\n')}`,
      );
    }
    // Two labels about one finding is not a ruling, it is two. Asked rather
    // than guessed: whichever one this picked would silence or fail to silence
    // a finding on a coin toss.
    const labels = [...new Set(found.map(([, label]) => label))];
    if (labels.length > 1) {
      throw new Error(`${where} is ${labels.join(' and ')} — say one thing about it, in one message.`);
    }

    // One label, maybe said more than once: "wont-fix, real bug but we won't
    // fix it here". Only one of those is the ruling; the other is the person's
    // own sentence, and cutting it out too leaves "but we it here" as the
    // reason — which a promotion would then teach. So one span comes out: the
    // label's own name when it was written, since that is how a ruling is
    // spelled on purpose, and otherwise the first.
    const label = labels[0]!;
    const [span] = found.find(([at]) => words.slice(at[0], at[1]).toLowerCase() === label) ?? found[0]!;
    const reason = FollowUp._reason(words.slice(0, span[0]) + ' ' + words.slice(span[1]));
    return {
      ref,
      label,
      ...(reason && { reason }),
      citations: FollowUp._citations(words),
    };
  }

  /**
   * Every place the words name a label, in the order they appear.
   *
   * All of them, not one per phrase: a label said twice has to be seen twice,
   * or the copy that was missed stays in the reason while the one that was
   * found is cut out of the middle of a sentence.
   */
  private static _labels(words: string): Array<[[number, number], CorrectionLabel]> {
    const hits: Array<[[number, number], CorrectionLabel]> = [];
    for (const { rx, label } of MATCHERS) {
      for (const hit of words.matchAll(rx)) hits.push([[hit.index, hit.index + hit[0].length], label]);
    }
    // Longest first where two start together, then left to right. A shorter
    // phrase inside one already taken is the same words being read twice —
    // `correct` inside `not correct`, `agree` inside `agreed`.
    hits.sort(([a], [b]) => a[0] - b[0] || b[1] - a[1]);
    const found: Array<[[number, number], CorrectionLabel]> = [];
    for (const hit of hits) {
      const [span] = hit;
      if (found.some(([other]) => span[0] < other[1] && other[0] < span[1])) continue;
      found.push(hit);
    }
    return found;
  }

  /** What is left after the reference and the label come out. */
  private static _reason(rest: string): string | undefined {
    let reason = rest.trim();
    // Loop, because "— it is because" is three of these in a row.
    for (;;) {
      const trimmed = reason.replace(/^[\s,:;.\-–—]+/, '').replace(FILLER, '');
      if (trimmed === reason) break;
      reason = trimmed;
    }
    reason = reason.replace(/[\s,:;.\-–—]+$/, '').replace(/\s+/g, ' ').trim();
    return reason || undefined;
  }

  /**
   * Paths in the words.
   *
   * A token counts when it looks like a path — it has a directory separator,
   * or a `:line` after it. Loose on purpose: the caller checks every one
   * against the tree and drops a word that only looked like a path (or refuses
   * it, where the label needs a citation), while a strict pattern
   * would quietly drop the citation a `incorrect` ruling needs to be recorded
   * at all.
   */
  private static _citations(words: string): string[] {
    const found: string[] = [];
    for (const raw of words.match(/[^\s,;()[\]"'`]+/g) ?? []) {
      const token = raw.replace(/[.,;:]+$/, '');
      if (!/\//.test(token) && !/^[\w.\-]+:\d+(?:-\d+)?$/.test(token)) continue;
      if (!found.includes(token)) found.push(token);
    }
    return found;
  }
}
