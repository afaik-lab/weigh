// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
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

  // Each skill refuses a CLI older than itself. A floor left behind lets an
  // older CLI through to a command it does not have.
  // Directories only: a file beside them, like the .DS_Store Finder writes,
  // is not a skill.
  const skills = readdirSync(new URL('../skills/', import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  test.each(skills)('is the floor in the %s skill', (name) => {
    const text = readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf-8');
    const floors = [...text.matchAll(/older than (\d+\.\d+\.\d+) \(this skill's version\)/g)];
    expect(floors.map((m) => m[1])).toEqual([VERSION]);
  });
});
