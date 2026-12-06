// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CommandHelp } from '../command-help.js';
import { reviewHelp } from './review.js';
import { showHelp } from './show.js';
import { answerHelp } from './answer.js';
import { askHelp } from './ask.js';
import { correctionsHelp } from './corrections.js';
import { contextHelp } from './context.js';
import { memoryHelp } from './memory.js';
import { sessionsHelp } from './sessions.js';
import { configHelp } from './config.js';
import { modelsHelp } from './models.js';
import { doctorHelp } from './doctor.js';

/** In the order `weigh --help` lists them: the review loop first, then questions, then the stores, then setup. */
export const COMMANDS: readonly CommandHelp[] = [
  reviewHelp,
  showHelp,
  answerHelp,
  askHelp,
  correctionsHelp,
  contextHelp,
  memoryHelp,
  sessionsHelp,
  configHelp,
  modelsHelp,
  doctorHelp,
];
