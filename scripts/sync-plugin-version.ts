// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Copies package.json's version into the plugin manifest and into each
// skill's version check. npm runs it as the `version` script, after
// `npm version` bumps package.json and before it commits and tags, so the
// release commit carries all of them. test/version.test.ts holds them equal.
//
// A skill refuses a CLI older than itself, so its check names its own version:
// a release that adds a command a skill calls makes an older CLI fail the
// check instead of failing partway through the skill.
//
// Each version is replaced in place rather than the file re-serialized, so the
// manifest and the skills keep their hand-written layout.

import { readdirSync, readFileSync, writeFileSync } from 'fs';

const root = new URL('../', import.meta.url);
const version: unknown = JSON.parse(readFileSync(new URL('package.json', root), 'utf-8')).version;
if (typeof version !== 'string') throw new Error('package.json has no version');

const manifest = new URL('.claude-plugin/plugin.json', root);
const before = readFileSync(manifest, 'utf-8');
const after = before.replace(/("version":\s*")[^"]*(")/, `$1${version}$2`);
if (after === before && JSON.parse(before).version !== version) {
  throw new Error('.claude-plugin/plugin.json has no "version" line to update');
}
writeFileSync(manifest, after);
console.log(`plugin.json -> ${version}`);

// Matches the check's wording in every skill: "older than 0.6.1 (this skill's version)".
const check = /(older than )\d+\.\d+\.\d+( \(this skill's version\))/g;
const skills = new URL('skills/', root);
// Directories only: a file beside them, like the .DS_Store Finder writes, is not a skill.
const names = readdirSync(skills, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
for (const name of names) {
  const file = new URL(`${name}/SKILL.md`, skills);
  const text = readFileSync(file, 'utf-8');
  if (text.match(check)?.length !== 1) {
    throw new Error(`skills/${name}/SKILL.md has no single "older than X (this skill's version)" check`);
  }
  writeFileSync(file, text.replace(check, `$1${version}$2`));
  console.log(`skills/${name} -> ${version}`);
}
