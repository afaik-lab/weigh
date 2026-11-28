// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { REPO_OPTION } from './options.js';

export const showHelp = new CommandHelp('show', 'Print a stored review again', () => `Usage: weigh show [<review>] --json

Print a review a run already wrote, as the same JSON review --json printed: by
id or path, or the last review of this branch. Nothing is re-run. JSON only for
now, so --json is required.

Options:
  -j, --json                Print JSON (required)
${REPO_OPTION}

Examples:
  weigh show --json | jq '.findings[] | .title'`);
