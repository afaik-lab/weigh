// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CommandHelp } from './command-help.js';
import { COMMANDS } from './commands/index.js';

/**
 * `weigh --help` and `weigh <command> --help`.
 *
 * The overview lists the commands and holds the options of a bare prompt,
 * which has no command name to hang its own help on. Each command's options
 * live with that command, so a reader looking for one flag reads one screen.
 */
export class Help {
  constructor(private readonly _commands: readonly CommandHelp[] = COMMANDS) {}

  /** The help for `name`, or undefined when it names no command. */
  for(name: string | undefined): string | undefined {
    return this._commands.find((c) => c.name === name)?.render();
  }

  overview(): string {
    const width = Math.max(...this._commands.map((c) => c.name.length)) + 4;
    const commands = this._commands.map((c) => `  ${c.name.padEnd(width)}${c.summary}`).join('\n');
    return `Usage: weigh <command> [options]
       weigh [options] [prompt]

Weigh reviews a branch read-only, and learns from your rulings on its findings.
Also installed as wei, a shorter name for the same command.

Commands:
${commands}

Run weigh <command> --help for a command's options and examples.

Asking a question:
  A prompt with no command asks the read-only reviewer about the repository.
  It reads the prompt from --prompt, else the first argument, else piped stdin.

  -p, --prompt <text>       The question
      --resume <file>       Continue a previous session, by the path of its .jsonl
      --no-session          Keep no transcript. Memories are still written,
                            without a session to attribute them to
  -m, --model <model>       Override the model; short names work (e.g. -m opus)
      --effort <level>      Reasoning depth: low | medium | high | xhigh | max
      --max-steps <n>       Maximum number of agent steps
      --max-cost <n>        Maximum cost in dollars, at API prices
      --no-progress         Silence the running commentary on stderr
  -u, --user <id>           Identity memories are stored under (default: $USER)
      --memory-backend <b>  "platform" (hosted Mem0) or "oss" (self-hosted)
      --no-memory           Skip recall and capture for this run

Common options:
      --repo <path>         Repository to work on (default: the working directory)
  -j, --json                Print JSON instead of text (NDJSON events for a prompt)
  -q, --quiet               No output; exit 0 on success, 1 on error
  -h, --help                Show help
  -v, --version             Print the version

Examples:
  weigh review --base main
  weigh answer "#3 is intentional, we validate at the edge src/api/dto.ts:12"
  weigh "Where is the retry logic?"
  echo "Summarize README.md" | weigh
  weigh --json -p "Search for TODO comments" | jq .
`;
  }
}
