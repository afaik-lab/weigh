// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { homedir } from 'os';
import { join, isAbsolute } from 'path';
import { mkdirSync } from 'fs';

/**
 * Everything nimbus owns lives here — never inside the repository under review.
 *
 * Config and credentials are separated from the cache because they have
 * different lifetimes: `~/.nimbus` is yours to keep, while worktrees and repo
 * clones can reach gigabytes and must be safe to delete, and worth caching in
 * CI. `NIMBUS_CACHE_DIR` moves the heavy half somewhere disposable.
 *
 * Functions rather than constants: the environment changes between calls, and
 * resolving once at import time would freeze whatever the first importer saw.
 * A relative override is ignored — honouring one would reintroduce exactly the
 * write-into-someone-else's-repo bug this module exists to prevent.
 */
function absoluteEnv(name: string): string | null {
  const value = process.env[name];
  return value && isAbsolute(value) ? value : null;
}

export function nimbusHome(): string {
  return absoluteEnv('NIMBUS_HOME') ?? join(homedir(), '.nimbus');
}

export function nimbusCache(): string {
  return absoluteEnv('NIMBUS_CACHE_DIR') ?? join(nimbusHome(), 'cache');
}

export const paths = {
  home: nimbusHome,
  cache: nimbusCache,
  /** Global settings. Repo-level overrides live in `<repo>/.nimbus.json`. */
  config: () => join(nimbusHome(), 'config.json'),
  /** Credentials. Authoritative for the variables nimbus owns. */
  envFile: () => join(nimbusHome(), '.env'),
  /** JSONL transcripts, one per invocation. */
  sessions: () => join(nimbusHome(), 'sessions'),
  /**
   * Stored reviews, as JSON, one directory per repository.
   *
   * Here and not under the cache. A worktree or a clone can be deleted and
   * rebuilt from the repository; a review is the only copy of what a run found,
   * and corrections are keyed to the findings in it.
   */
  reviews: () => join(nimbusHome(), 'reviews'),
  /**
   * Human rulings on findings, one JSON-lines file per repository.
   *
   * Beside the reviews they are keyed to, and for the same reason: this is the
   * only record that a person said a finding was wrong, deliberate or not
   * worth fixing, and nothing can rebuild it. It is also the one input that
   * works with no memory backend configured.
   */
  corrections: () => join(nimbusHome(), 'corrections'),
  /** Disposable checkouts of the code under review. */
  workspaces: () => join(nimbusCache(), 'workspaces'),
  /** Clones of repositories we have no local copy of. */
  repos: () => join(nimbusCache(), 'repos'),
};

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}
