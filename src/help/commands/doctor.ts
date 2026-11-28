// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { JSON_OPTION } from './options.js';

export const doctorHelp = new CommandHelp('doctor', 'Check the install: version, credentials, memory', () => `Usage: weigh doctor [options]

Check that Weigh can run here, and say what is missing. Runs no model.

Options:
${JSON_OPTION}`);
