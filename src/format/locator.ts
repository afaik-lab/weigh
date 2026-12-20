// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Where a finding points, written as markdown.
 *
 * Every location in a markdown review goes through one, so where it leads is
 * decided in one place. Printed locally it is the path and line. On a pull
 * request it is a link to that line at the reviewed commit, which still points
 * at the right code after the branch moves on.
 */
export interface Locator {
  at(path: string, line: number): string;
}
