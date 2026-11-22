// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readFileSync } from 'fs';

/** What VERSION holds when package.json cannot be read. `nimbus doctor` fails on it. */
export const UNKNOWN_VERSION = 'unknown';

/**
 * The version of this nimbus, read from its own package.json.
 *
 * One level up from this file is the package root whether it runs from `src/`
 * under bun or from `dist/` under node, and npm always publishes package.json.
 *
 * The Claude Code plugin in this repository reads it through `nimbus doctor`
 * to refuse a CLI older than the skill driving it. So a release that adds a
 * command a skill names has to bump this, or the check cannot see the gap.
 */
export const VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
    return typeof pkg.version === 'string' ? pkg.version : UNKNOWN_VERSION;
  } catch {
    return UNKNOWN_VERSION;
  }
})();
