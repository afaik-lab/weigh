// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { MEMORY_OPTIONS, REPO_OPTION, JSON_OPTION } from './options.js';

export const answerHelp = new CommandHelp('answer', 'Rule on a finding from a review', () => `Usage: weigh answer "<#n> <ruling>, <reason>" [options]

Rule on findings a review printed, against their fingerprints. Nothing is
re-reviewed and no model is called. Quote the message: a shell reads an
unquoted #3 as the start of a comment.

Rulings:
  incorrect      the review misread the code        (needs a reason and a citation)
  intentional    deliberate; how the repo does it   (needs a reason)
  wont-fix       a real defect, deprioritised
  out-of-scope   real, but not this change
  confirmed      the finding is right

A later review of the same code reads the ruling back: the two that concede the
defect stop it being reported here, and the two that dispute it are what a
--refute pass may stand on. The two that dispute it also teach: the reason you
give is written into what this repository is like, so the next review is told
it before it forms a view.

Options:
      --review <id>         The review the numbers belong to (default: the last
                            review of this branch)
      --no-promote          Record the ruling and teach nothing from it, for a
                            reason true of this branch only
${REPO_OPTION}
${JSON_OPTION}
  -q, --quiet               No output; exit 0 on success, 1 on error

${MEMORY_OPTIONS}

Examples:
  weigh answer "#3 is intentional, we validate at the edge src/api/dto.ts:12"
  weigh answer "#1 is incorrect, the guard is at src/cart.ts:40"`);
