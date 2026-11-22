// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { VERSION } from '../src/version.js';

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf-8'));

describe('the version a skill checks', () => {
  test('is the package version, not a fallback', () => {
    expect(VERSION).toBe(read('../package.json').version);
  });

  // One repository, one commit: the plugin and the CLI it drives move
  // together, so a release that bumps one and not the other is the skew the
  // doctor check exists to catch, introduced by hand.
  test('matches the plugin manifest', () => {
    expect(read('../.claude-plugin/plugin.json').version).toBe(VERSION);
  });
});
