// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { JSON_OPTION } from './options.js';

export const sessionsHelp = new CommandHelp('sessions', 'List or prune saved prompt transcripts', () => `Usage: weigh sessions <list|prune> [options]

The transcripts questions asked with a prompt leave behind, which --resume
continues. Memories are a separate store: see weigh memory.

  list        List sessions
  prune       Delete all but the newest sessions (needs --yes)

Options:
      --limit <n>           For list: maximum sessions to show
      --keep <n>            For prune: sessions to keep (default: sessionRetention)
  -y, --yes                 Confirm prune
${JSON_OPTION}

Examples:
  weigh sessions list --limit 10
  weigh sessions prune --keep 50 --yes`);
