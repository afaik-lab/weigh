// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Locator } from './locator.js';
import { MarkdownText } from './markdown-text.js';

/** `path:line` as code, for markdown read anywhere but on the forge that hosts the code. */
export class PlainLocator implements Locator {
  at(path: string, line: number): string {
    return MarkdownText.code(`${path}:${line}`);
  }
}
