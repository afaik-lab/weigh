// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { MEMORY_OPTIONS, REPO_OPTION, JSON_OPTION } from './options.js';

export const contextHelp = new CommandHelp('context', 'Read and write what Weigh knows about a repository', () => `Usage: weigh context <verb> [args] [options]

The claims a review is told about a repository before it reads the change.

  add         Write claims, read as JSON on stdin: one claim, or an array
  list        List the claims, with their ids
  search      Find claims that match a query
  recall      Show which claims a review of this change would be told, and why.
              No model call
  remove      Remove claims by id, printed in the shape add reads
  confirm     Mark claims by id as still true at HEAD, so list --stale stops
              offering them
  clear       Remove every claim about the repository (needs --yes)

Options:
${REPO_OPTION}
      --limit <n>           Maximum claims to list or search
      --stale               For list: only claims whose cited files changed since
                            they last held
      --path <prefix>       For list: only claims about this part of the
                            repository (relative to its root)
      --if-new              For add: skip a claim the repository already holds,
                            and hold back one that reads closely like a held
                            claim (knowledge.similar)
      --base <ref>          For recall: the ref to compare against
      --uncommitted         For recall: include uncommitted changes
  -y, --yes                 Confirm clear
${JSON_OPTION}

${MEMORY_OPTIONS}

Examples:
  weigh context list
  weigh context list --stale --path apps/api --limit 30
  echo '{"kind":"convention","statement":"...","evidence":["src/a.ts"]}' | weigh context add
  weigh context add --if-new < claims.json
  weigh context recall --base main
  weigh context remove 3f2a9c1e-…   (an id from context list)`);
