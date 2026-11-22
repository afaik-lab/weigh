// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { versionCheck } from '../src/doctor.js';
import { UNKNOWN_VERSION } from '../src/version.js';

describe('the nimbus version check', () => {
  test('passes a version it read', () => {
    expect(versionCheck('0.1.0')).toEqual({ name: 'nimbus', status: 'ok', detail: '0.1.0' });
  });

  // A skill cannot compare "unknown" against the version it needs, so the
  // check must stop it rather than let it carry on.
  test('fails when the version could not be read', () => {
    const check = versionCheck(UNKNOWN_VERSION);
    expect(check.status).toBe('fail');
    expect(check.fix).toBeDefined();
  });
});
