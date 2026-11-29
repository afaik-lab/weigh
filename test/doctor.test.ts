// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { captureCheck, versionCheck } from '../src/doctor.js';
import { UNKNOWN_VERSION } from '../src/version.js';

describe('the Weigh version check', () => {
  test('passes a version it read', () => {
    expect(versionCheck('0.1.0')).toEqual({ name: 'weigh', status: 'ok', detail: '0.1.0' });
  });

  // A skill cannot compare "unknown" against the version it needs, so the
  // check must stop it rather than let it carry on.
  test('fails when the version could not be read', () => {
    const check = versionCheck(UNKNOWN_VERSION);
    expect(check.status).toBe('fail');
    expect(check.fix).toBeDefined();
  });
});

describe('the capture check on the self-hosted backend', () => {
  const memory = (autoCapture: boolean, openRouterApiKey: string) => ({ autoCapture, oss: { openRouterApiKey } });

  test('passes with an OpenRouter key', () => {
    expect(captureCheck(memory(true, 'sk-or-v1-x'))?.status).toBe('ok');
  });

  // Nothing breaks without the key, so it warns rather than fails; but every
  // prompt run would warn on its own, so doctor says it first.
  test('warns without one, and names both ways out', () => {
    const check = captureCheck(memory(true, ''));
    expect(check?.status).toBe('warn');
    expect(check?.fix).toContain('OPENROUTER_API_KEY');
    expect(check?.fix).toContain('memory.autoCapture false');
  });

  test('says nothing when capture is off', () => {
    expect(captureCheck(memory(false, ''))).toBeUndefined();
  });
});
