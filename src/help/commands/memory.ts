// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { MEMORY_OPTIONS, JSON_OPTION } from './options.js';

export const memoryHelp = new CommandHelp('memory', 'Inspect or clear stored memories', () => `Usage: weigh memory <status|list|search|clear> [query] [options]

What questions asked with a prompt have stored. A review reads memory but does
not write to it.

  status      Which backend and identity memories use
  list        List stored memories
  search      Find memories that match a query
  clear       Delete your memories, or one session's (needs --yes)

Options:
      --session <id>        Only the memories one session wrote
      --limit <n>           Maximum memories to list or search
  -y, --yes                 Confirm clear
${JSON_OPTION}

${MEMORY_OPTIONS}

Examples:
  weigh memory status
  weigh memory search "deployment preferences"
  weigh memory clear --session 2026-01-01T00-00-00-000Z --yes`);
