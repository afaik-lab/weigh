// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { AgentConfig } from './config.js';
import { Corrections, FollowUp, Promotion, type Correction } from './corrections/index.js';
import { Knowledge } from './knowledge/index.js';
import { createMemoryStore } from './memory/index.js';
import { RulingExportCommand } from './export-cli.js';
import { resolveTarget } from './target.js';

export const CORRECTION_VERBS = ['list', 'promote', 'export'] as const;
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
  /** `promote`: show what would be written and write nothing. */
  dryRun?: boolean;
  /** `export`: every repository with a ledger, in one file. */
  allRepos?: boolean;
  /** `export`: the file to write. */
  out?: string;
  /** `export`: write the code parts of each finding. */
  includeCode?: boolean;
  /** `export`: replace the file when it exists. */
  yes?: boolean;
}

/**
 * `weigh corrections list` — what people have ruled, and what it does.
 *
 * Here for the same reason `weigh context list` is: a record nobody can read
 * back is a liability rather than an asset, and these records silence findings.
 * Anyone surprised by a finding that did not appear needs one command that
 * says why, without opening a JSON file.
 *
 * In force on this branch by default. The ledger keeps every ruling ever made,
 * including the ones a later ruling replaced, and a list that mixed them would
 * answer "what is in effect" with "what has ever been said".
 */
export async function runCorrectionsCommand(
  verb: CorrectionVerb,
  _args: string[],
  config: AgentConfig,
  options: CorrectionCommandOptions,
): Promise<number> {
  // Before the target is resolved: with --all-repos there is none, and the
  // command may run outside any repository.
  if (verb === 'export') {
    return new RulingExportCommand({
      json: options.json,
      ...(options.repo && { repo: options.repo }),
      ...(options.allRepos && { allRepos: true }),
      ...(options.out && { out: options.out }),
      ...(options.includeCode && { includeCode: true }),
      ...(options.yes && { yes: true }),
    }).run();
  }

  const target = resolveTarget({ ...(options.repo && { repo: options.repo }) });
  const ledger = new Corrections();

  if (verb === 'promote') return promote(target.root, target.branch, ledger, config, options);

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
      `  weigh answer "${FollowUp.example()}"`,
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
          `${everything.length - inForce.length} other ruling(s) were superseded or belong to another branch — weigh corrections list --all`,
        ]
      : [];
  return [head, '', ...lines, ...tail].join('\n');
}

/**
 * `weigh corrections promote` — teach what the ledger already knows.
 *
 * `weigh answer` promotes as it records, so this is the repair path, and it
 * exists because the common case is a machine with no backend configured: every
 * ruling made before one appears teaches nothing, and the ledger is the only
 * record that they were ever meant to. Run once after configuring a store and
 * the repository knows what it was told months ago.
 *
 * Idempotent, so running it twice is not a way to write a claim twice. With
 * `--dry-run` it needs no backend at all and prints what each ruling would
 * teach, which is the only way to read the shaping without a store.
 */
async function promote(
  root: string,
  branch: string | null,
  ledger: Corrections,
  config: AgentConfig,
  options: CorrectionCommandOptions,
): Promise<number> {
  const knowledge = new Knowledge(createMemoryStore(config.memory), config);
  const promotion = new Promotion(knowledge, (message) => process.stderr.write(`Warning: ${message}\n`));
  const inForce = ledger.inForce(root, branch);

  if (options.dryRun) {
    const would = inForce.flatMap((one) => {
      const claim = Promotion.claimFor(one);
      return claim ? [{ correction: one, claim }] : [];
    });
    if (options.json) {
      process.stdout.write(
        JSON.stringify({
          repo: root,
          dryRun: true,
          would: would.map(({ correction, claim }) => ({
            fingerprint: correction.fingerprint,
            label: correction.label,
            kind: claim.kind,
            statement: claim.statement,
            evidence: claim.evidence,
            applies: claim.applies,
          })),
        }) + '\n',
      );
      return 0;
    }
    if (would.length === 0) {
      process.stdout.write(`None of the ${inForce.length} ruling(s) in force teach anything.\n`);
      return 0;
    }
    process.stdout.write(
      [
        `${would.length} of ${inForce.length} ruling(s) in force would be written as claims:`,
        '',
        ...would.flatMap(({ correction, claim }) => [
          `  ${claim.kind}: ${claim.statement}`,
          `    from ${correction.label} on ${correction.fingerprint} · cites ${claim.evidence.join(' ')}`,
          `    applies to ${claim.applies.length ? claim.applies.join(' ') : 'wherever it is found by meaning'}`,
          '',
        ]),
      ].join('\n'),
    );
    return 0;
  }

  // Said rather than warned, and a failure rather than an empty answer: this
  // command is about the store, so "nothing to promote" and "nothing could be
  // written" must not print the same thing.
  if (!promotion.enabled) {
    process.stderr.write(
      `Cannot promote — memory is off: ${promotion.reason ?? 'no backend'}.\n` +
        'The rulings are safe in the ledger. See what they would teach: weigh corrections promote --dry-run\n',
    );
    return 1;
  }

  const pending = await promotion.pending(inForce, root);
  if (pending.length === 0) {
    if (options.json) {
      process.stdout.write(JSON.stringify({ repo: root, promoted: [], inForce: inForce.length }) + '\n');
      return 0;
    }
    process.stdout.write(`Nothing to promote — ${inForce.length} ruling(s) in force, all of them already taught.\n`);
    return 0;
  }

  const written = await promotion.of(pending, root);
  if (options.json) {
    process.stdout.write(
      JSON.stringify({
        repo: root,
        promoted: written.map((claim) => ({ kind: claim.kind, statement: claim.statement, evidence: claim.evidence })),
      }) + '\n',
    );
    return 0;
  }
  // Against the claims offered, not the rulings: two rulings that give the
  // same reason are one claim, and one write of it is the whole of a success.
  const offered = Promotion.claimsFor(pending).length;
  process.stdout.write(
    [
      `Promoted ${written.length} of ${offered} claim(s), from ${pending.length} ruling(s), into what this repository is like:`,
      '',
      ...written.map((claim) => `  ${claim.kind}: ${claim.statement}`),
      '',
    ].join('\n'),
  );
  return written.length === offered ? 0 : 1;
}
