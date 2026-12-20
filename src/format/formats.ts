// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { JsonFormat } from './json-format.js';
import { MarkdownFormat } from './markdown-format.js';
import type { ReviewFormat } from './review-format.js';
import { TextFormat } from './text-format.js';

/** The formats a review can be printed in, by the name `--format` takes. */
export const FORMAT_NAMES = ['text', 'markdown', 'json'] as const;
export type FormatName = (typeof FORMAT_NAMES)[number];

type Stream = { isTTY?: boolean; columns?: number };

/**
 * How each format is made. Only the terminal format reads the stream, for
 * colour and width; the others print the same wherever they go.
 */
const FACTORIES: Record<FormatName, (stream: Stream) => ReviewFormat> = {
  text: (stream) => TextFormat.for(stream),
  markdown: () => new MarkdownFormat(),
  json: () => new JsonFormat(),
};

/** Finds a format by name, so a command never has to know which classes exist. */
export class Formats {
  /** The format called `name`, for output going to `stream`. */
  static named(name: string, stream: Stream): ReviewFormat {
    if (!Formats._known(name)) {
      throw new Error(`Unknown format "${name}". Use one of: ${FORMAT_NAMES.join(', ')}.`);
    }
    return FACTORIES[name](stream);
  }

  /** Own keys only, so a name like `constructor` is not mistaken for a format. */
  private static _known(name: string): name is FormatName {
    return Object.hasOwn(FACTORIES, name);
  }
}
