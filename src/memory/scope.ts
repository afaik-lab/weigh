// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { AgentConfig } from '../config.js';
import { repoSlug } from '../target.js';
import type { MemoryScope } from './types.js';

/**
 * Which of the three scopes a memory belongs to.
 *
 * The axis is `runId`, which is why it stops meaning "one CLI invocation" the
 * moment anything is remembered about code: a thread about a change has to
 * survive across runs, and a transcript's name cannot. Three scopes, told apart
 * by prefix so one filter serves all of them:
 *
 * - **target** — `local:<repo>@<branch>` — one change under review: what was
 *   found on it, and what you said back. A PR target is `github:owner/repo#42`,
 *   which arrives with the GitHub work.
 * - **repo** — `repo:<repo>` — what this repository is like: its conventions,
 *   its invariants, the things that are true of it between changes.
 * - **user** — no id at all — what holds wherever you are reviewing.
 *
 * A class rather than three string templates because the prefixes are a
 * protocol: `Scope.repo(...)` written in one place and parsed in another is how
 * conventions stop being recalled in the wrong repository.
 */
export class Scope {
  private constructor(
    /** The `runId` this scope filters on. Absent is user scope, not "any". */
    readonly id: string | undefined,
  ) {}

  /** Everything that holds wherever you are reviewing. */
  static user(): Scope {
    return new Scope(undefined);
  }

  /** One repository, by its local identity. */
  static repo(root: string): Scope {
    return new Scope(`repo:${repoSlug(root)}`);
  }

  /**
   * One change under review.
   *
   * Keyed to the branch, since that is what a local change is: a branch is a
   * moving pointer, and the thread is about the work on it rather than about
   * any one commit.
   */
  static target(root: string, branch: string): Scope {
    return new Scope(`local:${repoSlug(root)}@${branch}`);
  }

  get isUser(): boolean {
    return this.id === undefined;
  }

  /**
   * The scope as the store takes it.
   *
   * `resolveScope` does the same for a raw session id. Both exist because a
   * session is not one of the three — it is a transcript, and the prompt path
   * attributes memories to one without claiming they are about code.
   */
  for(config: AgentConfig): MemoryScope {
    return {
      userId: config.memory.userId,
      agentId: config.memory.agentId,
      ...(this.id && { runId: this.id }),
    };
  }

  toString(): string {
    return this.id ?? 'user';
  }
}
