// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Formats, type ReviewFormat } from './format/index.js';
import { ReviewStore, type StoredReview } from './record/index.js';
import { writeOut } from './stdout.js';
import { resolveTarget } from './target.js';

export interface ShowOptions {
  /** An id or a path. Default: the last review of this branch. */
  review?: string;
  repo?: string;
  /** The same as `format: 'json'`. */
  json: boolean;
  /** `text`, `markdown` or `json`. Default: text. */
  format?: string;
}

/**
 * `weigh show <review>` — a stored review, printed again.
 *
 * Until this, a review could be read only by the run that wrote it: `answer
 * --review <id>` could target one and nothing could print one. So anything
 * driving Weigh from outside had to run a review to see one, and running a
 * review renumbers the findings under the person who is reading them.
 *
 * Every format is drawn from the record, the same way `weigh review` draws its
 * own report. So `--format text` prints what the run printed, and `--json`
 * prints the record exactly as stored, which is what `review --json` printed.
 */
export class ShowCommand {
  constructor(private readonly _options: ShowOptions) {}

  async run(): Promise<number> {
    // Settled before the review is looked up, so a bad flag is refused
    // whether or not there is anything to show.
    const format = this._format();
    await writeOut(format.render(this._review()));
    return 0;
  }

  /**
   * The format asked for.
   *
   * `--json` is kept as the short way to ask for JSON. Asked for alongside a
   * different `--format`, neither wins: the two flags disagree, and guessing
   * which one was meant prints something nobody asked for.
   */
  private _format(): ReviewFormat {
    const { json, format } = this._options;
    if (json && format !== undefined && format !== 'json') {
      throw new Error(`--json prints JSON, and --format asks for ${format}. Pass one of them.`);
    }
    let name = format ?? 'text';
    if (json) name = 'json';
    return Formats.named(name, process.stdout);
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
