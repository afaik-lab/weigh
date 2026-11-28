// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Copies package.json's version into the plugin manifest. npm runs it as the
// `version` script, after `npm version` bumps package.json and before it
// commits and tags, so the release commit carries both. test/version.test.ts
// holds them equal.
//
// The version line is replaced in place rather than the file re-serialized,
// so the manifest keeps its hand-written layout.

import { readFileSync, writeFileSync } from 'fs';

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
