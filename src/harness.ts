// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';

/**
 * The tool `outputFormat` submits through. Not a tool nimbus declares, and not
 * named in either list — it is how the SDK returns a schema-constrained
 * answer, so it must never be denied wholesale.
 */
export const REPORT_TOOL = 'StructuredOutput';
import type { Effort } from './config.js';
import { WITHHELD_TOOLS, READ_ONLY_TOOLS, ToolGuard } from './tools/index.js';
import type { ToolHooks } from './tools/root.js';

export interface HarnessRequest {
  /** The repository under review. Every tool is rooted here. */
  root: string;
  /** Standing instructions. Never the `claude_code` preset — see below. */
  instructions: string;
  model: string;
  /** How deeply the model reasons before answering. */
  effort: Effort;
  maxSteps: number;
  maxCost: number;
  /** Confinement, coverage and progress. */
  hooks?: ToolHooks;
  /**
   * Fires when the run is about to finish, and may send it back. The reviewer
   * uses it for the coverage floor; the chat path passes nothing.
   */
  onStop?: HookCallback;
  /**
   * Fires before the review is submitted, and may refuse it. Separate from
   * `onStop` because submitting ends the turn — see CoverageGate.report.
   */
  onReport?: HookCallback;
}

/**
 * The options every nimbus run is made of.
 *
 * One builder rather than two call sites, because the interesting part is not
 * the model or the ceilings — it is the isolation, and isolation that is
 * assembled twice is isolation that is eventually assembled once.
 *
 * ## The repository under review configures nothing
 *
 * This is the rule `config.ts` is built around, and the Agent SDK is the first
 * runtime that can break it by default. `cwd` here is someone else's branch,
 * and with default options the SDK loads that directory's `.claude/settings.json`,
 * its CLAUDE.md, and its hooks — which are shell commands. Measured: a
 * `SessionStart` hook in a reviewed repository executes on the machine running
 * the review before the model is ever called.
 *
 * Two settings close it, and both have to stay:
 *
 * - `settingSources: []` loads no settings file from anywhere, so neither the
 *   reviewed repository nor the user's own `~/.claude` can reconfigure a
 *   review. nimbus already has three config layers; it does not need a fourth
 *   that arrives with the code under review.
 * - a `custom` system prompt rather than `{ type: 'preset', preset:
 *   'claude_code' }`, because the preset pulls in CLAUDE.md — which, again, is
 *   a file the branch under review can write.
 *
 * `test/agent.test.ts` asserts both, and asserts that the tool lists below
 * reach the options at all. None of it is a default, so none of it is safe
 * from a later edit that looks harmless.
 */
export function harnessOptions(request: HarnessRequest): Options {
  const guard = new ToolGuard(request.root, request.hooks ?? {});

  return {
    model: request.model,
    effort: request.effort,
    cwd: request.root,

    settingSources: [],
    systemPrompt: { type: 'custom', prompt: request.instructions },

    allowedTools: [...READ_ONLY_TOOLS],
    disallowedTools: [...WITHHELD_TOOLS],
    // Nobody is there to answer a prompt. `dontAsk` denies what `default`
    // would ask about, which is the difference between a headless run that
    // stops early and one that hangs forever.
    permissionMode: 'dontAsk',

    hooks: {
      PreToolUse: [
        { hooks: [guard.hook] },
        // Matched by name: this one only has an opinion about the review being
        // submitted, and running it on every read would be noise.
        ...(request.onReport ? [{ matcher: REPORT_TOOL, hooks: [request.onReport] }] : []),
      ],
      // Coverage, counted where a read is known to have succeeded. Matched by
      // name so the hook is not woken for every other tool as well.
      PostToolUse: [{ matcher: 'Read', hooks: [guard.completed] }],
      ...(request.onStop && { Stop: [{ hooks: [request.onStop] }] }),
    },

    maxTurns: request.maxSteps,
    maxBudgetUsd: request.maxCost,
  };
}
