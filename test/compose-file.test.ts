// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ComposeFile } from '../src/memory/index.js';

const root = join(import.meta.dir, '..');
const onDisk = readFileSync(join(root, 'docker-compose.yml'), 'utf-8');

describe('the compose file weigh memory compose prints', () => {
  test('is the repository file, not a copy of it', () => {
    expect(ComposeFile.read()).toBe(onDisk);
  });

  test('ships in the package', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
    expect(pkg.files).toContain('docker-compose.yml');
  });

  // Piped through `docker compose -f -`, the project would otherwise be named
  // after whatever directory the user stood in, and so would the volumes.
  test('names its project, so the volumes do not depend on where it runs', () => {
    expect(onDisk).toMatch(/^name: weigh$/m);
  });

  // The Qdrant client is pinned for mem0; a server that moved on under it
  // breaks recall without an error.
  test('pins every image to a version', () => {
    const images = [...onDisk.matchAll(/^\s+image:\s*(\S+)/gm)].map((m) => m[1]!);
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) expect(image).toMatch(/:[^:]*\d[^:]*$/);
  });

  test('is printed by the CLI', () => {
    const out = spawnSync('bun', ['--env-file=/dev/null', join(root, 'src', 'cli.ts'), 'memory', 'compose'], {
      encoding: 'utf-8',
      env: { ...process.env, WEIGH_MEMORY: '0' },
    });
    expect(out.status).toBe(0);
    expect(out.stdout).toBe(onDisk);
  }, 20_000);
});
