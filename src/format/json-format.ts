// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { StoredReview } from '../record/index.js';
import type { ReviewFormat } from './review-format.js';

/**
 * The record exactly as stored, on one line.
 *
 * Not a presentation of the review: it is the review. So it is printed as it
 * was read, including anything a later build added, and in the shape
 * `review --json` printed when the run ended.
 */
export class JsonFormat implements ReviewFormat {
  render(review: StoredReview): string {
    return JSON.stringify(review.toJSON()) + '\n';
  }
}
