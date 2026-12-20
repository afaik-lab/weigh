// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { MEMORY_OPTIONS, REPO_OPTION, JSON_OPTION } from './options.js';

export const correctionsHelp = new CommandHelp('corrections', 'List your rulings, teach from them, or export them', () => `Usage: weigh corrections <list|promote|export> [options]

The rulings weigh answer recorded.

  list        The rulings in force on this branch
  promote     Teach what past rulings say about the repository. weigh answer
              already does this as it records; run it once after configuring
              a memory backend, for rulings made before there was one
  export      Write your rulings to a file you can read, then choose to
              send. Nothing is sent. One entry per finding: its title,
              severity, confidence and category, your ruling and reason,
              and the weigh and model that ran the review

Options:
      --all                 For list: every ruling ever made, not only the ones
                            in force on this branch
      --limit <n>           For list: maximum rulings to show
      --dry-run             For promote: print what each ruling would teach and
                            write nothing (needs no backend)
      --out <file>          For export: where to write (default: weigh-rulings.json)
      --include-code        For export: add each finding's file, line, body,
                            evidence and suggestion
      --all-repos           For export: every repository you have ruled in, in
                            one file
  -y, --yes                 For export: replace the file if it exists
${REPO_OPTION}
${JSON_OPTION}

${MEMORY_OPTIONS}

Examples:
  weigh corrections list
  weigh corrections list --all
  weigh corrections promote --dry-run
  weigh corrections export --all-repos`);
