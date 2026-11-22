// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ReviewStore, type StoredReview } from './record/index.js';
import { writeOut } from './stdout.js';
import { resolveTarget } from './target.js';

export interface ShowOptions {
  /** An id or a path. Default: the last review of this branch. */
  review?: string;
  repo?: string;
  json: boolean;
}

/**
 * `nimbus show <review> --json` — a stored review, read back.
 *
 * Until this, a review could be read only by the run that wrote it: `answer
 * --review <id>` could target one and nothing could print one. So anything
 * driving nimbus from outside had to run a review to see one, and running a
 * review renumbers the findings under the person who is reading them.
 *
 * It prints the record exactly as stored, which is the shape `review --json`
 * printed when the run ended. One shape, so a reader written against either
 * reads both.
 *
 * JSON only, for now. Text is a presentation of the record, and the formatter
 * that draws one from a stored review is owed to the PR comment, the format
 * that decides its interface. Without `--json` this refuses rather than
 * improvising a text form, so adding the real one later changes nobody's
 * output.
 */
export class ShowCommand {
  constructor(private readonly _options: ShowOptions) {}

  async run(): Promise<number> {
    if (!this._options.json) {
      throw new Error('nimbus show prints a stored review as JSON, and has no text form yet. Pass --json.');
    }
    await writeOut(JSON.stringify(this._review().toJSON()) + '\n');
    return 0;
  }

  /**
   * The review asked for.
   *
   * A named review with no `--repo` is looked up across every repository: an
   * id is what a report printed, and holding one should be enough. Unnamed, it
   * is the one `answer` would rule on, by the same rule.
   */
  private _review(): StoredReview {
    const { review, repo } = this._options;
    const store = new ReviewStore();
    if (review && !repo) return store.load(review);
    const target = resolveTarget({ ...(repo && { repo }) });
    return store.pick(target.root, target.branch, review);
  }
}

export async function runShowCommand(options: ShowOptions): Promise<number> {
  return new ShowCommand(options).run();
}
