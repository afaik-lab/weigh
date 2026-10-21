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
 * held to.
 */
export { KINDS, SOURCES, claimInputSchema, claimMetadataSchema } from './schema.js';
export type { ClaimInput, ClaimMetadata, ClaimSource, Kind } from './schema.js';
export { Claim } from './claim.js';
export { Knowledge } from './store.js';
