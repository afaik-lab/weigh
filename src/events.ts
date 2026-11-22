// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What a run tells its watcher while it is running.
 *
 * In its own module because three things now depend on it and none of them
 * depends on the others: the reviewer and the refuter emit these, and the
 * progress reporter consumes them. Left on the reviewer, the refuter had to
 * import from the module that will import it back.
 */
export type ReviewEvent =
  | { type: 'tool_call'; name: string; detail?: string }
  | { type: 'coverage_nudge'; read: number; expected: number }
  | { type: 'done'; findings: number };
