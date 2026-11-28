// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** One command's line in `weigh --help`, and the whole of `weigh <command> --help`. */
export class CommandHelp {
  constructor(
    readonly name: string,
    readonly summary: string,
    // A function, so text that reads live state (the model catalogue) is built
    // only when that command's help is asked for.
    private readonly _body: () => string,
  ) {}

  render(): string {
    return this._body().trimEnd() + '\n';
  }
}
