// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { spawn } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const cli = join(import.meta.dir, '..', 'src', 'cli.ts');

describe('a reader that goes away', () => {
  test('ends the run quietly, with the code a closed pipe gets', async () => {
    // `nimbus doctor | head -3`, with the reader gone before the first write
    // rather than after three lines, so the write is certain to fail.
    const home = mkdtempSync(join(tmpdir(), 'nimbus-pipe-'));
    try {
      const child = spawn('bun', ['--env-file=/dev/null', cli, 'doctor'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NIMBUS_HOME: home, NIMBUS_MEMORY: '0' },
      });
      child.stdout.destroy();
      let stderr = '';
      child.stderr.on('data', (chunk) => (stderr += chunk));
      const code = await new Promise<number | null>((resolve) => child.on('close', resolve));

      expect(stderr).not.toContain('EPIPE');
      expect(code).toBe(141);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 20_000);
});
