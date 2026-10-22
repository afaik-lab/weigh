import { Corrections, FollowUp, type Correction } from './corrections/index.js';
import { resolveTarget } from './target.js';

export const CORRECTION_VERBS = ['list'] as const;
export type CorrectionVerb = (typeof CORRECTION_VERBS)[number];

export function isCorrectionVerb(value: string | undefined): value is CorrectionVerb {
  return CORRECTION_VERBS.includes(value as CorrectionVerb);
}

export interface CorrectionCommandOptions {
  json: boolean;
  /** Which repository's rulings. Default: the working directory. */
  repo?: string;
  /** Every ruling ever made, not only the ones in force on this branch. */
  all?: boolean;
  limit?: number;
}

/**
 * `nimbus corrections list` — what people have ruled, and what it does.
 *
 * Here for the same reason `nimbus context list` is: a record nobody can read
 * back is a liability rather than an asset, and these records silence findings.
 * Anyone surprised by a finding that did not appear needs one command that
 * says why, without opening a JSON file.
 *
 * In force on this branch by default. The ledger keeps every ruling ever made,
 * including the ones a later ruling replaced, and a list that mixed them would
 * answer "what is in effect" with "what has ever been said".
 */
export async function runCorrectionsCommand(
  _verb: CorrectionVerb,
  _args: string[],
  options: CorrectionCommandOptions,
): Promise<number> {
  const target = resolveTarget({ ...(options.repo && { repo: options.repo }) });
  const ledger = new Corrections();

  const everything = ledger.all(target.root);
  const inForce = ledger.inForce(target.root, target.branch);
  const shown = (options.all ? everything : inForce).slice(0, options.limit ?? Infinity);

  if (options.json) {
    process.stdout.write(
      JSON.stringify({
        repo: target.root,
        branch: target.branch,
        path: ledger.fileFor(target.root),
        count: shown.length,
        recorded: everything.length,
        corrections: shown.map((one) => one.toJSON()),
      }) + '\n',
    );
    return 0;
  }

  process.stdout.write(render(shown, everything, inForce, target.branch, options) + '\n');
  return 0;
}

function render(
  shown: readonly Correction[],
  everything: readonly Correction[],
  inForce: readonly Correction[],
  branch: string | null,
  options: CorrectionCommandOptions,
): string {
  const where = branch ?? 'a detached HEAD';
  if (everything.length === 0) {
    return [
      'Nobody has ruled on a finding in this repository yet.',
      `  nimbus answer "${FollowUp.example()}"`,
    ].join('\n');
  }
  if (shown.length === 0) {
    return `${everything.length} ruling(s) recorded, none of them in force on ${where} — see them with --all.`;
  }

  const lines = shown.flatMap((one) => [one.describe(), '']);
  const head = options.all
    ? `${shown.length} of ${everything.length} ruling(s) ever recorded here:`
    : `${shown.length} ruling(s) in force on ${where}:`;
  const tail =
    !options.all && everything.length > inForce.length
      ? [
          `${everything.length - inForce.length} other ruling(s) were superseded or belong to another branch — nimbus corrections list --all`,
        ]
      : [];
  return [head, '', ...lines, ...tail].join('\n');
}
