// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { StoredReview } from '../record/index.js';

/**
 * One way of presenting a stored review.
 *
 * A format returns a string and writes nothing. Where the string goes — a
 * terminal, a file, a PR comment — is a delivery, with its own target and its
 * own ways to fail, and it is not decided here.
 *
 * It takes the stored review, not a live result. The record is the review;
 * every format is a presentation of it, so a review printed again reads the
 * same as it did when it ran.
 */
export interface ReviewFormat {
  render(review: StoredReview): string;
}
