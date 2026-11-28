// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { REPO_OPTION, JSON_OPTION } from './options.js';

export const configHelp = new CommandHelp('config', 'Show or change settings, and where each comes from', () => `Usage: weigh config <list|get|set|path> [key] [value]

Every value is shown with the layer it came from: default, repo (the
repository's .weigh.json), file (your config file), env or flag.

  list        Every setting, its value and its source
  get <key>   One setting
  set <key> <value>
              Write a setting to your config file
  path        Where Weigh keeps its files

Options:
${REPO_OPTION}
${JSON_OPTION}

Examples:
  weigh config list
  weigh config get model
  weigh config set refute true`);
