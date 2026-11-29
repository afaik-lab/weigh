// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readFileSync } from 'fs';

/**
 * The Docker Compose file for the self-hosted backend, as the package ships it.
 *
 * Read rather than embedded, so the repository's docker-compose.yml stays the
 * one copy. Two levels up from this file is the package root whether it runs
 * from `src/memory/` under bun or from `dist/memory/` under node, and the
 * package's `files` list ships the compose file beside package.json.
 */
export class ComposeFile {
  static readonly URL = new URL('../../docker-compose.yml', import.meta.url);

  /** The file's text. Throws when the install is missing it. */
  static read(): string {
    try {
      return readFileSync(ComposeFile.URL, 'utf-8');
    } catch {
      throw new Error(
        'This install of Weigh has no docker-compose.yml. Reinstall it with npm install -g @afaik-lab/weigh.',
      );
    }
  }
}
