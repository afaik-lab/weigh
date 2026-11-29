// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const cli = join(import.meta.dir, '..', 'src', 'cli.ts');

describe('weigh config set', () => {
  // Only known settings get through, and the write loop refuses the names that
  // would reach Object.prototype besides.
  test('refuses a key that would write to Object.prototype', () => {
    const home = mkdtempSync(join(tmpdir(), 'weigh-config-'));
    try {
      for (const key of ['__proto__.polluted', 'constructor.prototype.polluted']) {
        const out = spawnSync('bun', ['--env-file=/dev/null', cli, 'config', 'set', key, '1'], {
          encoding: 'utf-8',
          env: { ...process.env, WEIGH_HOME: home },
        });
        expect(out.status).toBe(1);
        expect(out.stderr).toContain('Unknown setting');
      }
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 20_000);
});
