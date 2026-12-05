// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { MEMORY_OPTIONS, REPO_OPTION } from './options.js';

export const askHelp = new CommandHelp('ask', 'Ask the read-only reviewer about the repository', () => `Usage: weigh ask [options] <question>

Ask the read-only reviewer a question about the repository. It reads, searches
and answers; it cannot change a file or run a command. The question comes from
the arguments, else --prompt, else piped stdin.

Each run keeps a transcript, which --resume continues: see weigh sessions.

Options:
  -p, --prompt <text>       The question
      --resume <file>       Continue a previous session, by the path of its .jsonl
      --no-session          Keep no transcript. Memories are still written,
                            without a session to attribute them to
  -m, --model <model>       Override the model; short names work (e.g. -m opus)
      --effort <level>      Reasoning depth: low | medium | high | xhigh | max
      --max-steps <n>       Maximum number of agent steps
      --max-cost <n>        Maximum cost in dollars, at API prices
      --no-progress         Silence the running commentary on stderr
${REPO_OPTION}
  -j, --json                Print NDJSON events instead of text
  -q, --quiet               No output; exit 0 on success, 1 on error

${MEMORY_OPTIONS}

Examples:
  weigh ask "Where is the retry logic?"
  echo "Summarize README.md" | weigh ask
  weigh ask --json "Search for TODO comments" | jq .
  weigh ask --resume ~/.weigh/sessions/<file>.jsonl "And the tests?"`);
