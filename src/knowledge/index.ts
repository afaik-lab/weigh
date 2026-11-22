// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What nimbus knows about a repository, as opposed to about a change.
 *
 * A review reads code and reports on it. What it cannot read off a diff is what
 * the repository is *like* — which service owns the tokens, which patterns are
 * deliberate, which file everything breaks in. That is written down here, by a
 * priming agent before any review and by nimbus afterwards, and recalled into
 * the review context so a finding about a house convention is never born.
 *
 * One class each: `Claim` is one thing that is true, `Knowledge` is the typed
 * way in and out of the store, and `schema.ts` is the contract every writer is
 * held to. `Recall` is how claims find their way to a change — four mechanisms
 * over three scopes — `KnowledgeBlock` is one labelled group of what it found,
 * and `Recalled` is the whole of it, budgeted and rendered for the prompt.
 * `Novelty` keeps a claim the repository already holds from being written again.
 */
export { KINDS, SOURCES, claimInputSchema, claimMetadataSchema } from './schema.js';
export type { ClaimInput, ClaimMetadata, ClaimSource, Kind } from './schema.js';
export { Claim } from './claim.js';
export { Knowledge } from './store.js';
export type { ConfirmAt } from './store.js';
export { KnowledgeBlock } from './block.js';
export { RecalledClaim } from './recalled-claim.js';
export type { Mechanism } from './recalled-claim.js';
export { Recalled } from './recalled.js';
export { Recall } from './recall.js';
export { Novelty } from './novelty.js';
export type { SkipReason, Skipped } from './novelty.js';
export { Staleness } from './staleness.js';
export type { StaleClaim, StaleReason } from './staleness.js';
export type { ChangeUnderReview, RecallLimits } from './recall.js';
