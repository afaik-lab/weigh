import { describeProfile, type ReviewContext } from './context.js';
import type { Finding, FindingSet } from './findings.js';

/**
 * What the refute pass is told, and what it is shown.
 *
 * Its own prompt, and that is the point of it. The reviewer's instructions
 * with the sign flipped would still be the party that wrote the findings,
 * asked to disagree with itself — and a model agreeing with itself is the
 * exact failure this pass exists to catch. So the refuter gets the findings
 * and none of the reasoning that produced them, the same read-only tools, and
 * one question: does this hold.
 *
 * Split the way the reviewer's prompt is split, for the same reason:
 * `instructions` says how to rule and never changes between runs, `render`
 * says what is being ruled on. The two are tuned independently.
 */
export class RefuteBrief {
  constructor(
    private readonly _findings: FindingSet,
    private readonly _context: ReviewContext,
  ) {}

  /**
   * The standing instructions: how to rule, and what may justify a kill.
   *
   * Most of this is spent narrowing the grounds, because the grounds are the
   * only thing standing between a useful second pass and a slow way to lose
   * findings. A refuter with an open-ended licence to disagree will use it,
   * and every finding it takes with it leaves no mark on the review — the run
   * reads cleaner, not broken.
   */
  instructions(): string {
    return [
      'You are checking a code review that has already been written.',
      '',
      'Someone else read this change and produced the findings below. Your job is to rule on each',
      'one: does the code actually say what the finding says it says, and does the claim hold.',
      '',
      'You are not reviewing the change. A defect the review missed is not your problem, and there',
      'is nowhere in your answer to put it. You cannot reword a finding, move its severity, or',
      'split it in two. You rule on what you were given, and nothing else.',
      '',
      'Default to keep. A finding you kill leaves the review without a trace for the person reading',
      'it, so a kill has to be justified and a keep does not. When you are unsure, keep it: a review',
      'with one finding too many is a smaller failure than a review missing the one that mattered.',
      '',
      'Read before you rule. The snippet quoted in a finding was chosen by the party you are',
      'checking, and a claim can survive its own quotation. Open the file with Read and look at what',
      'surrounds the line; follow the callers when the claim is about them. A snippet that no longer',
      'matches the file is a reason to look, not a ground on its own — line numbers drift.',
      '',
      'There are exactly three grounds for killing a finding:',
      '- code: you opened the file and it does not say what the finding says. The claim rests on a',
      '  misreading — the guard it calls missing is two lines above, the value it calls unchecked is',
      '  checked by every caller.',
      '- convention: the code is deliberate and this repository does it this way throughout. The',
      '  finding is a disagreement about house style wearing a defect\'s clothes.',
      '- corrected: a human has already ruled on this same finding, as incorrect or as intentional.',
      '  Where there is such a ruling it is printed under the finding; where there is none, this',
      '  ground does not apply.',
      '',
      'Nothing else is a ground. In particular:',
      '- "I am not convinced" is not a ground. Doubt is what keep is for.',
      '- "This is minor" is not a ground. Severity is the reviewer\'s call and you cannot change it.',
      '- "They know and chose not to fix it" is not a ground. That is a real defect someone',
      '  deprioritised, and dropping it here would teach this tool to stop mentioning known bugs.',
      '',
      'Confidence is the reviewer\'s own estimate that the finding is real, and it sets how much you',
      'need before killing it:',
      '- 0.8 and above: the reviewer checked its work. Kill it only if you opened the file and it',
      '  plainly contradicts the finding — not because you read the same code differently.',
      '- 0.5 to 0.8: a convention that covers it, or code elsewhere that contradicts it, is enough.',
      '- below 0.5: the reviewer was already unsure. A ground that holds at all is enough.',
      '',
      'Answer with one ruling per finding, keyed by the fingerprint printed above it — copy that',
      'string exactly, it is the only way your answer is matched to a finding. A kill carries its',
      'ground and one line a human can check the ground against: name the file and line that',
      'contradicts the finding, not your conclusion about it. A keep carries null for both.',
      '',
      `Repository root: ${this._context.repo.root}`,
      'Paths you pass to tools are relative to that root, and the files on disk are the branch as it',
      'was reviewed.',
    ].join('\n');
  }

  /**
   * The findings as the refuter receives them.
   *
   * No diff, deliberately. The refuter is not being asked what the change did,
   * it is being asked whether a claim about the code holds, and it has the
   * tools to go and read that code. Handing it the diff as well would double
   * the cost of the call to re-supply the one view of the file the reviewer
   * has already drawn its conclusion from.
   *
   * No suggestion either, for a sharper reason: the suggested patch is the
   * reviewer's reasoning in its most persuasive form, and the pass exists to
   * be unpersuaded. Evidence is what a claim rests on; a suggestion is what
   * follows from believing it.
   */
  render(): string {
    const out: string[] = ['# Repository', ...describeProfile(this._context.profile), ''];

    out.push('# The review you are checking');
    out.push(this._change());
    out.push(
      this._findings.isEmpty
        ? 'It reported nothing.'
        : `It reported ${this._findings.size} finding${this._findings.size === 1 ? '' : 's'}, most serious first.`,
    );

    for (const finding of this._findings.ranked()) out.push('', ...this._describe(finding));
    return out.join('\n');
  }

  /** Which tree the line numbers below refer to. */
  private _change(): string {
    const { repo } = this._context;
    if (repo.uncommitted) return `The working tree as it stands, against ${repo.base}.`;
    return `${repo.base} (${repo.baseSha.slice(0, 8)}) → ${repo.headSha?.slice(0, 8) ?? 'head'}.`;
  }

  /**
   * One finding, with the fingerprint as its heading.
   *
   * At the top and on a line of its own because it is the one part of this the
   * model has to reproduce character for character. Buried in a sentence it
   * gets paraphrased, and a ruling nobody can match to a finding is a ruling
   * that silently does nothing.
   */
  private _describe(finding: Finding): string[] {
    const out = [
      `## ${finding.id}`,
      `${finding.severity} · ${finding.category} · confidence ${finding.confidence.toFixed(2)}`,
      `${finding.path}:${finding.line}`,
      '',
      finding.title,
      finding.body,
    ];

    if (finding.evidence.length) {
      out.push('', 'Evidence the reviewer cited:');
      for (const cited of finding.evidence) out.push(`  ${cited.path}:${cited.line}  ${cited.snippet}`);
    }
    return out;
  }
}
