// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Silences a dependency banner that would otherwise corrupt stdout.
 *
 * Something in the transitive dependency tree calls dotenv's `config()` at
 * import time, and dotenv 17 prints an "injected env (N) from .env // tip: …"
 * line to STDOUT on every call. For a headless agent that is not cosmetic: it
 * puts non-JSON lines into `--json` output and breaks any `| jq` pipeline.
 *
 * `DOTENV_CONFIG_QUIET` is dotenv's own switch for this. It has to be set
 * before those modules are evaluated, which is why this lives in its own module
 * imported first — ES imports are evaluated in source order, so anything set in
 * cli.ts's own body would run far too late.
 *
 * `??=` so an explicit DOTENV_CONFIG_QUIET=false still wins.
 */
process.env.DOTENV_CONFIG_QUIET ??= 'true';
