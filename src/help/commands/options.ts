// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Option lines more than one command's help shows, so they read the same in each.

// Every command that loads config takes these, because the flags are applied
// to the config rather than to one command.
export const MEMORY_OPTIONS = `Memory:
  -u, --user <id>           Identity memories are stored under (default: $USER)
      --memory-backend <b>  "platform" (hosted Mem0) or "oss" (self-hosted)
      --no-memory           Skip recall and capture for this run`;

export const REPO_OPTION = `      --repo <path>         Repository it is about (default: the working directory)`;

export const JSON_OPTION = `  -j, --json                Print JSON instead of text`;

export const FORMAT_OPTION = `      --format <f>          text (default), markdown or json`;
