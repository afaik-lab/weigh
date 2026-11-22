// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { Ceilings } from '../src/ceilings.js';

const ceilings = new Ceilings(60, 1.0);

describe('a run that threw', () => {
  test('the budget ceiling is recognised from the message, because it carries no code', () => {
    // `maxBudgetUsd` throws out of the iterator rather than producing a
    // result, and the throw has nothing on it to switch on but its text.
    const stopped = ceilings.fromError(new Error('Exceeded maximum budget of $1'));
    expect(stopped?.reason).toBe('cost');
    expect(stopped?.detail).toContain('--max-cost');
  });

  test('the turn ceiling too', () => {
    expect(ceilings.fromError(new Error('reached max turns'))?.reason).toBe('steps');
  });

  test('anything else is a fault, not a ceiling', () => {
    // The distinction the reviewer acts on: a ceiling is an outcome, a fault
    // is raised. Matching too broadly here would dress a broken run up as a
    // review that merely ran out of room.
    expect(ceilings.fromError(new Error('ENOENT: no such file or directory'))).toBeUndefined();
  });

  test('something thrown that is not an Error still reads', () => {
    expect(ceilings.fromError('max budget reached')?.reason).toBe('cost');
  });
});

describe('a result that is not a success', () => {
  test('names the ceiling it hit, and the flag that raises it', () => {
    expect(ceilings.fromResult({ subtype: 'error_max_turns' })).toEqual({
      reason: 'steps',
      detail: 'it reached the ceiling of 60 steps. Raise --max-steps to let it run longer.',
    });
    expect(ceilings.fromResult({ subtype: 'error_max_budget_usd' }).reason).toBe('cost');
  });

  test('an unrecognised subtype is reported as itself rather than guessed at', () => {
    const stopped = ceilings.fromResult({ subtype: 'error_during_execution', errors: ['socket hang up'] });
    expect(stopped.reason).toBe('error');
    expect(stopped.detail).toContain('error_during_execution');
    expect(stopped.detail).toContain('socket hang up');
  });

  test('no errors to quote is not an empty dash', () => {
    expect(ceilings.fromResult({ subtype: 'error_during_execution' }).detail).toBe(
      'the run ended as error_during_execution.',
    );
  });
});
