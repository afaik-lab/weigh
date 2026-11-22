// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Why a run stopped before it finished, when it did. */
export interface StoppedReason {
  reason: 'cost' | 'steps' | 'error';
  /** A sentence, ending in a full stop, naming the fix where there is one. */
  detail: string;
}

/**
 * Reads the ceilings back out of a run that hit one.
 *
 * Here rather than on the reviewer because there are two callers now, and
 * because of how the SDK reports this. A ceiling arrives two different ways —
 * `maxTurns` as an `error_max_turns` result, `maxBudgetUsd` as a throw out of
 * the iterator with no code on it — so recognising one means matching a
 * message against a regular expression. That is a thing to own in one place.
 * Copied into a second caller it rots quietly: the SDK rewords the message,
 * one copy is updated, and the other starts reporting a ceiling as a fault.
 */
export class Ceilings {
  constructor(
    private readonly _maxSteps: number,
    private readonly _maxCost: number,
  ) {}

  /** The ceiling behind a thrown iteration, or undefined if it was a fault. */
  fromError(err: unknown): StoppedReason | undefined {
    const message = err instanceof Error ? err.message : String(err);
    if (/maximum budget|max budget/i.test(message)) return this._cost();
    if (/maximum (number of )?turns|max turns/i.test(message)) return this._steps();
    return undefined;
  }

  /** Why a result that is not a success is not a success. */
  fromResult(result: { subtype: string; errors?: readonly string[] }): StoppedReason {
    switch (result.subtype) {
      case 'error_max_turns':
        return this._steps();
      case 'error_max_budget_usd':
        return this._cost();
      default:
        return {
          reason: 'error',
          detail: `the run ended as ${result.subtype}${
            result.errors?.length ? ` — ${result.errors[0]}` : ''
          }.`,
        };
    }
  }

  private _cost(): StoppedReason {
    return {
      reason: 'cost',
      // Rounded, because this number can be arithmetic rather than a figure
      // someone typed: what is left of a ceiling after a first call is a
      // float, and `$0.8765432109999999` reads as a bug in the tool.
      detail: `it reached the ceiling of $${this._maxCost.toFixed(2)}. Raise --max-cost to let it run longer.`,
    };
  }

  private _steps(): StoppedReason {
    return {
      reason: 'steps',
      detail: `it reached the ceiling of ${this._maxSteps} steps. Raise --max-steps to let it run longer.`,
    };
  }
}
