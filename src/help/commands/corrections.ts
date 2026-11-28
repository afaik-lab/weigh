// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { MEMORY_OPTIONS, REPO_OPTION, JSON_OPTION } from './options.js';

export const correctionsHelp = new CommandHelp('corrections', 'List your rulings, or teach from them', () => `Usage: weigh corrections <list|promote> [options]

The rulings weigh answer recorded.

  list        The rulings in force on this branch
  promote     Teach what past rulings say about the repository. weigh answer
              already does this as it records; run it once after configuring
              a memory backend, for rulings made before there was one

Options:
      --all                 For list: every ruling ever made, not only the ones
                            in force on this branch
      --limit <n>           For list: maximum rulings to show
      --dry-run             For promote: print what each ruling would teach and
                            write nothing (needs no backend)
${REPO_OPTION}
${JSON_OPTION}

${MEMORY_OPTIONS}

Examples:
  weigh corrections list
  weigh corrections list --all
  weigh corrections promote --dry-run`);
