// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { existsSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { Corrections, FollowUp } from './corrections/index.js';
import { RulingCollector, RulingExport } from './export/index.js';
import { ReviewStore } from './record/index.js';
import { writeOut } from './stdout.js';
import { resolveTarget } from './target.js';

/** Where the file goes when `--out` is not given: the working directory. */
export const DEFAULT_EXPORT_FILE = 'weigh-rulings.json';

export interface RulingExportCommandOptions {
  json: boolean;
  /** Which repository's rulings. Default: the working directory. */
  repo?: string;
  /** Every repository with a ledger, in one file. */
  allRepos?: boolean;
  /** Where to write. Default: `weigh-rulings.json` in the working directory. */
  out?: string;
  /** Write each finding's path, line, body, evidence and suggestion. */
  includeCode?: boolean;
  /** Replace the file when it exists. */
  yes?: boolean;
}

/**
 * `weigh corrections export` — your rulings, in a file you can read and send.
 *
 * It writes a file and stops. Nothing is sent: the tester reads the file, and
 * sends it if they are happy with what is in it. That is the whole opt-in.
 *
 * A file that exists is not replaced without `-y`. It may be one the tester
 * already read and edited.
 */
export class RulingExportCommand {
  constructor(
    private readonly _options: RulingExportCommandOptions,
    private readonly _ledger: Corrections = new Corrections(),
    private readonly _store: ReviewStore = new ReviewStore(),
  ) {}

  async run(): Promise<number> {
    if (this._options.allRepos && this._options.repo) {
      throw new Error('--all-repos and --repo contradict each other. Pass one.');
    }

    const collector = new RulingCollector(this._ledger, this._store);
    const rulings = this._options.allRepos ? collector.everywhere() : collector.of(this._target());

    if (rulings.length === 0) {
      if (this._options.json) {
        // The same keys as when a file is written, so a script reads one shape.
        await writeOut(
          JSON.stringify({
            type: 'export',
            path: null,
            count: 0,
            unfound: 0,
            code: Boolean(this._options.includeCode),
            notes: [],
          }) + '\n',
        );
        return 0;
      }
      const where = this._options.allRepos ? 'on this machine' : 'in this repository';
      await writeOut(
        [`Nobody has ruled on a finding ${where} yet, so there is nothing to export.`, `  weigh answer "${FollowUp.example()}"`, ''].join('\n'),
      );
      return 0;
    }

    const path = resolve(this._options.out ?? DEFAULT_EXPORT_FILE);
    if (existsSync(path) && !this._options.yes) {
      throw new Error(`${path} already exists. Pass -y to replace it, or name another file with --out.`);
    }

    const file = RulingExport.of(rulings, { code: Boolean(this._options.includeCode) });
    writeFileSync(path, file.text());

    // On stderr, so a `--json` reader gets them too and stdout stays one object.
    const notes = collector.notes();
    for (const note of notes) process.stderr.write(`Warning: ${note}\n`);
    if (file.unfound > 0) {
      process.stderr.write(
        `Warning: ${file.unfound} ruling(s) have no confidence in the file: their review, or the finding in it, was not found.\n`,
      );
    }

    if (this._options.json) {
      await writeOut(
        JSON.stringify({ type: 'export', path, count: file.size, unfound: file.unfound, code: file.code, notes }) + '\n',
      );
      return 0;
    }
    await writeOut(this._describe(file, path));
    return 0;
  }

  private _target(): string {
    return resolveTarget({ ...(this._options.repo && { repo: this._options.repo }) }).root;
  }

  /** What was written, what was left out, and that nothing was sent. */
  private _describe(file: RulingExport, path: string): string {
    let contents: string[];
    if (file.code) {
      contents = [
        "  In it: each finding's title, severity, confidence, category, file, line, body,",
        '  evidence and suggestion; the ruling and its reason; the weigh and model that ran',
        '  the review.',
        '  Left out: who ruled, branch names, and the repository path.',
      ];
    } else {
      contents = [
        "  In it: each finding's title, severity, confidence and category; the ruling and",
        '  its reason; the weigh and model that ran the review.',
        '  Left out: code, file paths, who ruled, branch names, and the repository path.',
        '  Add the code with --include-code.',
      ];
    }
    return [
      `Wrote ${file.size} ruling(s) to ${path}`,
      '',
      ...contents,
      '  Your reasons are copied as you typed them, paths and all.',
      '',
      'Nothing has been sent. Read the file, and send it if you are happy with it.',
      '',
    ].join('\n');
  }
}
