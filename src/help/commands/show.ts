// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { REPO_OPTION } from './options.js';

export const showHelp = new CommandHelp('show', 'Print a stored review again', () => `Usage: weigh show [<review>] [--format text|markdown|json]

Print a review a run already wrote: by id or path, or the last review of this
branch. Nothing is re-run. Text is what the run printed. Markdown is the same
review for a pull request or an issue. JSON is the record as stored, which is
what review --json printed.

Options:
      --format <f>          text (default), markdown or json
  -j, --json                The same as --format json
${REPO_OPTION}

Examples:
  weigh show
  weigh show --format markdown > review.md
  weigh show --json | jq '.findings[] | .title'`);
