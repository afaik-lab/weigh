// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { FLOATING, ModelCatalogue, MODELS, resolveModel } from './models.js';
import { writeOut } from './stdout.js';

/**
 * `nimbus models` — what this account can actually run, from the source.
 *
 * Always a fresh fetch rather than a cache read. The command exists to answer
 * "what can I type here", and answering it from a cache that might predate the
 * model being asked about would defeat the point — a subprocess is the right
 * price for the one command whose whole job is to be current.
 */
export async function runModelsCommand(options: { json: boolean }): Promise<number> {
  let catalogue: ModelCatalogue;
  try {
    catalogue = ModelCatalogue.of(await ModelCatalogue.fetch(), Date.now());
    catalogue.save();
  } catch (err: any) {
    // Falling back rather than failing: an offline machine still benefits from
    // being told what the static table holds, as long as it is told which it
    // is looking at.
    if (options.json) {
      await writeOut(JSON.stringify({ source: 'fallback', error: err.message, models: MODELS }) + '\n');
      return 1;
    }
    await writeOut(
      `Could not reach Claude Code (${err.message}).\n\nFalling back to the built-in list:\n${ModelCatalogue.empty().describe()}\n`,
    );
    return 1;
  }

  if (options.json) {
    await writeOut(JSON.stringify({ source: 'live', fetchedAt: catalogue.fetchedAt, models: catalogue.rows }) + '\n');
    return 0;
  }

  const width = Math.max(...catalogue.rows.map((r) => r.value.length));
  const lines = catalogue.rows.map((row) => {
    const canonical = row.resolvedModel && row.resolvedModel !== row.value ? ` → ${row.resolvedModel}` : '';
    return `  ${row.value.padEnd(width)}${canonical}\n  ${' '.repeat(width)}  ${row.description}`;
  });

  // The short names are the reason people mistype a model, so say where each
  // one currently lands rather than leaving it to be inferred from the rows.
  const shortcuts = FLOATING.map((alias) => {
    try {
      return `  ${alias.padEnd(8)} → ${resolveModel(alias, catalogue)}`;
    } catch {
      return `  ${alias.padEnd(8)} → (not offered by this install)`;
    }
  });

  await writeOut(
    `${lines.join('\n\n')}\n\nShortcuts:\n${shortcuts.join('\n')}\n\n` +
      'Any Claude model id is accepted in full, including provider-prefixed ones.\n',
  );
  return 0;
}
