// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { KnowledgeBlock } from './block.js';

/**
 * What reaches one review, in the blocks it is read in.
 *
 * The point of this is a finding that is never born. A convention has to be in
 * the context before the model forms a view of the change, or the finding is
 * produced every run and killed at refute — which costs a call, reads as noise,
 * and teaches nobody anything. So what Weigh knows about the repository goes
 * in with the diff.
 *
 * The blocks arrive already filled; this owns the budget over them. What does
 * not fit is named in its block rather than dropped quietly, which is the rule
 * the coverage ledger already follows: a review that was shown eleven of
 * nineteen claims should say so, because the eight it did not see are exactly
 * the ones that would explain a finding it got wrong.
 */
export class Recalled {
  constructor(
    private readonly _blocks: readonly KnowledgeBlock[],
    /** Characters of claims to inline. The block's own budget, like the diff's. */
    budget: number,
  ) {
    this._fit(budget);
  }

  /** The blocks in reading order, those with something in them. */
  get blocks(): readonly KnowledgeBlock[] {
    return this._blocks.filter((block) => !block.isEmpty);
  }

  /** Claims found, whether or not they fit. */
  get size(): number {
    return this._blocks.reduce((n, block) => n + block.size, 0);
  }

  get isEmpty(): boolean {
    return this.size === 0;
  }

  /** How many were found and left out of the prompt. */
  get dropped(): number {
    return this._blocks.reduce((n, block) => n + block.dropped, 0);
  }

  /** One line for the progress reporter, before the review starts. */
  describe(): string {
    const parts = this.blocks.map((block) => `${block.label} ${block.size}`);
    const dropped = this.dropped ? ` · ${this.dropped} over budget` : '';
    return `${this.size} claim${this.size === 1 ? '' : 's'} recalled — ${parts.join(', ')}${dropped}`;
  }

  /**
   * Spends the budget in priority order, not in reading order.
   *
   * The thread on this change is filled first and is never capped: a
   * correction that fell off the end of a budget would be a defect silenced by
   * accident, which is worse than a review that runs with no memory at all.
   * Everything else takes what is left, in the order the blocks declare.
   *
   * An uncapped block still pays for what it uses. A thread longer than the
   * budget leaves nothing, and the other blocks then name all their claims as
   * dropped.
   */
  private _fit(budget: number): void {
    let left = budget;
    for (const block of [...this._blocks].sort((a, b) => a.priority - b.priority)) {
      let kept = 0;
      for (const entry of block.found) {
        const cost = entry.describe().join('\n').length + 1;
        if (block.capped && cost > left) break;
        left = Math.max(0, left - cost);
        kept++;
      }
      block.keep(kept);
    }
  }

  /**
   * The part of the reviewer's instructions that only applies when something
   * was recalled.
   *
   * Four sentences do the work. The first is why the claims are there at all:
   * a change that follows a convention this repository holds is not a finding.
   * The second is the one promotion rests on, and it was added after watching a
   * review read a promoted claim and report the finding anyway, in a weaker
   * form — it had been told that the precondition holds elsewhere, and reported
   * the code for not checking it again. A claim that answers a finding has to
   * answer the class of it, or promotion buys a reworded finding rather than no
   * finding. The third is the escape hatch, because knowledge goes stale
   * silently and a reviewer that trusts a stale claim over the code in front of
   * it produces the most confusing kind of false positive. The fourth keeps the
   * citation rule intact: a claim is context, never the evidence a finding rests
   * on.
   */
  instructions(): string {
    return [
      '',
      'Before the change you will find what Weigh already knows about this repository, in',
      'labelled blocks, each claim with where it can be checked.',
      '',
      '- Judge the change against them. Code that follows a convention recorded there is not a',
      '  finding, and reporting it as one is the failure these blocks exist to prevent.',
      '- A claim that records a guarantee is an answer about that guarantee. Code which relies on',
      '  one is not a finding for relying on it, and neither is code that does not check it again.',
      '  If you think the guarantee is thinner than the claim says, say that in your summary.',
      '- They are dated, and they can be wrong. If the code says otherwise, the code is right:',
      '  note in your summary that the claim looks out of date, and do not report the change as',
      '  a defect for disagreeing with it.',
      '- Never cite a claim as the evidence for a finding. Evidence is code you read.',
    ].join('\n');
  }

  /** The blocks as the model receives them, above the change. */
  render(): string {
    const blocks = this.blocks.filter((block) => block.kept.length > 0 || block.dropped > 0);
    if (blocks.length === 0) return '';

    const out = ['# What Weigh knows'];
    for (const block of blocks) {
      out.push('', `## ${block.label}`, block.note, '');
      for (const entry of block.kept) out.push(...entry.describe());
      if (block.dropped > 0) {
        out.push(
          '',
          `${block.dropped} further claim${block.dropped === 1 ? '' : 's'} in this block did not fit the context.`,
        );
      }
    }
    return out.join('\n');
  }

  toJSON(): Record<string, unknown> {
    return {
      claims: this.size,
      dropped: this.dropped,
      blocks: this.blocks.map((block) => block.toJSON()),
      rendered: this.render(),
    };
  }

  /**
   * The same claims with their scores, for calibrating the retrieval.
   *
   * The caps and the threshold are numbers nobody can pick honestly from a
   * design document, so this prints what came back and why: twenty real claims
   * about a repository you know, run against a branch you know, and read it.
   */
  explain(): string {
    if (this.isEmpty) return 'Nothing recalled for this change.';
    const out: string[] = [];
    for (const block of this.blocks) {
      out.push(`${block.label} — ${block.size} claim(s), ${block.dropped} over budget`);
      for (const entry of block.found) {
        out.push(`  ${entry.claim.kind}: ${entry.claim.statement}`, entry.explain());
      }
      out.push('');
    }
    return out.join('\n').trimEnd();
  }
}
