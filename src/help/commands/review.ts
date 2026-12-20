// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { CommandHelp } from '../command-help.js';
import { FORMAT_OPTION, JSON_OPTION, MEMORY_OPTIONS } from './options.js';

export const reviewHelp = new CommandHelp('review', 'Review the current branch against its base', () => `Usage: weigh review [options]

Review the changes on a branch, read-only. The review is stored, so weigh show
can print it again and weigh answer can rule on its findings.

What to review:
      --repo <path>         Repository to review (default: the working directory)
      --base <ref>          Compare against this ref (default: the repo's default branch)
      --head <ref>          Review this commit rather than HEAD (not with --uncommitted)
      --uncommitted         Review the working tree, uncommitted changes included
      --fresh               Review as though this branch had never been reviewed: no
                            findings carried, no outcomes, no rulings applied
                            (config: continuation)

How it runs:
  -m, --model <model>       Override the model; short names work (e.g. -m opus).
                            weigh models lists them
      --effort <level>      Reasoning depth: low | medium | high | xhigh | max
      --max-steps <n>       Maximum number of agent steps
      --max-cost <n>        Maximum cost in dollars, at API prices
      --coverage-floor <n>  Share of changed files a review must open (0 disables)
      --confidence-floor <n>
                            Confidence a finding needs to be reported. What falls
                            below is shown as suppressed, not dropped (0 disables)
      --rereview-confidence-floor <n>
                            Confidence a new finding needs when a commit is
                            re-reviewed for rulings made since. New low and nit
                            findings are held back regardless (default 0.8)
      --refute              Put the findings to a second call that tries to kill them.
                            Fewer false positives, roughly twice the calls
                            (config: refute)
      --no-refute           Skip that pass for this run, whatever the config says
      --dry-run             Assemble the review context and print it; no model call

${MEMORY_OPTIONS}

Output:
${FORMAT_OPTION}
${JSON_OPTION}
  -q, --quiet               No output; exit 0 on success, 1 on error
      --no-progress         Silence the running commentary a review writes to stderr
      --no-session          Keep no stored review, which later runs reconcile against

Examples:
  weigh review --base main
  weigh review --uncommitted
  weigh review --base main --refute
  weigh review --base main --json | jq .findings
  weigh review --base main --format markdown > review.md
  weigh review --base main --dry-run --json | jq .estimate`);
