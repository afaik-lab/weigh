// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describeModels } from '../../models.js';
import { CommandHelp } from '../command-help.js';
import { JSON_OPTION } from './options.js';

export const modelsHelp = new CommandHelp('models', 'List the models you can pick with -m', () => `Usage: weigh models [options]

Refresh the list of models from your Claude Code install and print it.

Options:
${JSON_OPTION}

Models:
${describeModels()}
  Any Claude model id is accepted in full.`);
