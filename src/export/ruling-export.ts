// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { VERSION } from '../version.js';
import { ExportedRuling } from './exported-ruling.js';
import { RULINGS_FORMAT, RULINGS_VERSION, rulingExportSchema, type RulingExportJson } from './schema.js';

export interface RulingExportOptions {
  /** Write the code parts of each finding. Off unless the tester asks. */
  code: boolean;
  now?: Date;
  /** The weigh writing the file. A parameter so tests can pin it. */
  weigh?: string;
}

/**
 * A file of rulings, on its way to a tester's disk or back from one.
 *
 * Pretty-printed, because the tester reads it before sending it. Nothing here
 * sends anything: the file is the whole output.
 */
export class RulingExport {
  private constructor(
    readonly rulings: readonly ExportedRuling[],
    readonly code: boolean,
    readonly exported: string,
    readonly weigh: string,
  ) {}

  static of(rulings: readonly ExportedRuling[], options: RulingExportOptions): RulingExport {
    return new RulingExport(
      rulings,
      options.code,
      (options.now ?? new Date()).toISOString(),
      options.weigh ?? VERSION,
    );
  }

  /**
   * Reads a file back, or says why it cannot.
   *
   * This is the reader the eval harness uses, so a file from a later format
   * gets its own message. It is not broken, only newer.
   */
  static parse(text: string, where = '<memory>'): RulingExport {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err: any) {
      throw new Error(`${where}: not a rulings export (${err?.message ?? err})`);
    }

    const parsed = rulingExportSchema.safeParse(raw);
    if (parsed.success) {
      const data = parsed.data;
      return new RulingExport(data.rulings.map((one) => ExportedRuling.from(one)), data.code, data.exported, data.weigh);
    }

    const head = raw as { format?: unknown; version?: unknown } | null;
    if (head?.format === RULINGS_FORMAT && typeof head.version === 'number' && head.version !== RULINGS_VERSION) {
      throw new Error(`${where}: rulings export version ${head.version}, and this build reads ${RULINGS_VERSION}`);
    }
    const issue = parsed.error.issues[0];
    const at = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new Error(`${where}: not a rulings export — ${issue?.message ?? 'unrecognised shape'}${at}`);
  }

  get size(): number {
    return this.rulings.length;
  }

  /** How many entries were written from the ledger alone. */
  get unfound(): number {
    return this.rulings.filter((one) => !one.found).length;
  }

  toJSON(): RulingExportJson {
    return {
      format: RULINGS_FORMAT,
      version: RULINGS_VERSION,
      exported: this.exported,
      weigh: this.weigh,
      code: this.code,
      rulings: this.rulings.map((one) => one.toJSON(this.code)),
    };
  }

  /** The file's contents. */
  text(): string {
    return JSON.stringify(this.toJSON(), null, 2) + '\n';
  }
}
