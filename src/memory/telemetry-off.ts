// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Turns off mem0ai's built-in telemetry.
 *
 * mem0ai sends usage events to PostHog (us.i.posthog.com) unless told not to:
 * an `init` event on every client, and a sample of `add`/`search`/... calls.
 * The hosted client is worse: it fetches the account email from /v1/ping and
 * uses it as the PostHog id. Weigh users never agreed to any of that.
 *
 * mem0ai reads `MEM0_TELEMETRY` once, when its module is evaluated, so this
 * must run before mem0ai loads. ES imports evaluate in source order, which is
 * why it is a side-effect module imported first by both memory adapters.
 *
 * `??=` so an explicit MEM0_TELEMETRY=true in the environment still wins.
 */
process.env.MEM0_TELEMETRY ??= 'false';
