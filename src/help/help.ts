// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CommandHelp } from './command-help.js';
import { COMMANDS } from './commands/index.js';

/**
 * `weigh --help` and `weigh <command> --help`.
 *
 * The overview lists the commands and the options they share. Each command's
 * options live with that command, so a reader looking for one flag reads one
 * screen.
 */
export class Help {
  constructor(private readonly _commands: readonly CommandHelp[] = COMMANDS) {}

  /** Whether `name` is a command. The CLI refuses any other first word. */
  has(name: string): boolean {
    return this._commands.some((c) => c.name === name);
  }

  /** The help for `name`, or undefined when it names no command. */
  for(name: string | undefined): string | undefined {
    return this._commands.find((c) => c.name === name)?.render();
  }

  overview(): string {
    const width = Math.max(...this._commands.map((c) => c.name.length)) + 4;
    const commands = this._commands.map((c) => `  ${c.name.padEnd(width)}${c.summary}`).join('\n');
    return `Usage: weigh <command> [options]

Weigh reviews a branch read-only, and learns from your rulings on its findings.
Also installed as wei, a shorter name for the same command.

Commands:
${commands}

Run weigh <command> --help for a command's options and examples.

Common options:
      --repo <path>         Repository to work on (default: the working directory)
  -j, --json                Print JSON instead of text
  -q, --quiet               No output; exit 0 on success, 1 on error
  -h, --help                Show help
  -v, --version             Print the version

Examples:
  weigh review --base main
  weigh answer "#3 is intentional, we validate at the edge src/api/dto.ts:12"
  weigh ask "Where is the retry logic?"
`;
  }
}
