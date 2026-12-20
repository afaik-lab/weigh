// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { StoredReview } from '../record/index.js';
import type { ReviewFormat } from './review-format.js';
import { ReviewRenderer } from './review-renderer.js';
import { ReviewView } from './review-view.js';

/** The terminal report: coloured when a person is watching, folded to the width they have. */
export class TextFormat implements ReviewFormat {
  constructor(private readonly _renderer: ReviewRenderer) {}

  /** Colour and width taken from the stream the report is going to. */
  static for(stream: { isTTY?: boolean; columns?: number }): TextFormat {
    return new TextFormat(ReviewRenderer.for(stream));
  }

  render(review: StoredReview): string {
    return this._renderer.review(ReviewView.of(review));
  }
}
