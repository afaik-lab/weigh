// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Severity, VerdictLevel } from '../findings.js';

/**
 * ANSI styling, or nothing at all.
 *
 * Every method is a no-op on a plain palette, so callers never branch on
 * whether colour is in play — the decision is made once, here.
 */
export class Palette {
  private constructor(private readonly _enabled: boolean) {}

  /**
   * Colour when a human is watching and has not asked us not to.
   *
   * NO_COLOR is honoured whatever its value, per the convention; FORCE_COLOR
   * wins over a non-TTY so `weigh review | less -R` still has colour when
   * asked for.
   */
  static for(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv = process.env): Palette {
    if (env.NO_COLOR !== undefined) return new Palette(false);
    if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0') return new Palette(true);
    return new Palette(Boolean(stream.isTTY));
  }

  static plain(): Palette {
    return new Palette(false);
  }

  private _wrap(code: string, text: string): string {
    return this._enabled ? `\u001b[${code}m${text}\u001b[0m` : text;
  }

  bold(text: string): string {
    return this._wrap('1', text);
  }

  dim(text: string): string {
    return this._wrap('2', text);
  }

  path(text: string): string {
    return this._wrap('36', text);
  }

  good(text: string): string {
    return this._wrap('32', text);
  }

  /** The recommendation, in the colour of what it recommends. */
  verdict(level: VerdictLevel, text: string): string {
    const code: Record<VerdictLevel, string> = { block: '1;31', needs_work: '1;33', approve: '1;32' };
    return this._wrap(code[level], text);
  }

  /** Consequence, not decoration: the colour is the severity. */
  severity(severity: Severity, text: string): string {
    const code: Record<Severity, string> = {
      critical: '1;31',
      high: '31',
      medium: '33',
      low: '34',
      nit: '2',
    };
    return this._wrap(code[severity], text);
  }
}
