// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { realpathSync } from 'fs';
import { dirname, isAbsolute, resolve, sep } from 'path';

/**
 * Keeps every tool inside the repository under review.
 *
 * The reviewer reads whatever a model asks it to read, and the model is acting
 * on the contents of someone else's pull request. Without this, "read
 * ../../.ssh/id_rsa" or a symlink committed into the branch is a working
 * exfiltration primitive against whoever runs the review.
 *
 * Confinement is checked after resolving symlinks, not before. A lexical check
 * passes `repo/link/secrets` whenever `link` points outside the tree, which is
 * a file the branch under review can add.
 */
export type Confined = { ok: true; path: string } | { ok: false; error: string };

/**
 * Notified of every path a tool was asked for.
 *
 * Coverage has to be counted somewhere, and counting it here — where the path
 * is already being resolved — makes it a fact about what the tools did rather
 * than an inference from how the SDK happens to report tool calls.
 */
export interface PathRecorder {
  record(path: string): void;
}

/**
 * What the tools tell the run about themselves.
 *
 * Both halves used to be reported from inside the tool implementations,
 * because the alternative at the time was reading the SDK's item stream
 * alongside its text stream — which consumes the same response body twice, and
 * on some provider paths left one consumer waiting forever. nimbus no longer
 * implements the tools, and the arrangement that replaced them is better than
 * the one it worked around: a `PreToolUse` hook sees every call, to every
 * tool, before any of them runs.
 */
export interface ToolHooks {
  /** A call is starting. `detail` is what it was pointed at. */
  onCall?(name: string, detail?: string): void;
  /** A read completed. Only sound after the operation succeeds. */
  recorder?: PathRecorder;
}

/** What a call was pointed at, in one line: the file, or the pattern and where. */
export function describeArgs(args: { path?: string; pattern?: string }): string | undefined {
  if (args.pattern) return args.path ? `${args.pattern}  in ${args.path}` : args.pattern;
  return args.path;
}

/** Realpath of the longest existing prefix — the part symlinks can act on. */
function realExistingPrefix(path: string): string {
  let current = path;
  for (;;) {
    try {
      return realpathSync(current);
    } catch {
      const parent = dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

function contains(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent + sep);
}

/**
 * Resolves a model-supplied path against the repository root.
 *
 * Relative paths are taken as relative to the root, not to the process's
 * working directory — the model is told it is looking at a repository, and
 * `src/index.ts` must mean the same thing wherever nimbus was launched from.
 */
export function confine(root: string, path?: string): Confined {
  const realRoot = realExistingPrefix(resolve(root));
  const candidate = path === undefined ? realRoot : isAbsolute(path) ? resolve(path) : resolve(realRoot, path);

  if (!contains(realRoot, realExistingPrefix(candidate))) {
    return { ok: false, error: `Path is outside the repository under review: ${path}` };
  }
  return { ok: true, path: candidate };
}

/** Path as the model should see it: relative to the root, never absolute. */
export function display(root: string, path: string): string {
  const realRoot = realExistingPrefix(resolve(root));
  const real = realExistingPrefix(path);
  return contains(realRoot, real) ? real.slice(realRoot.length + 1) || '.' : path;
}
