// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { AgentConfig } from './config.js';
import { pruneSessions, summarizeSessions } from './session.js';

export const SESSION_VERBS = ['list', 'prune'] as const;
export type SessionVerb = (typeof SESSION_VERBS)[number];

export function isSessionVerb(value: string | undefined): value is SessionVerb {
  return SESSION_VERBS.includes(value as SessionVerb);
}

export interface SessionCommandOptions {
  json: boolean;
  limit?: number;
  keep?: number;
  yes: boolean;
}

/**
 * `nimbus sessions <verb>` — inspect and prune local transcripts.
 * The memory-side counterpart is `nimbus memory <verb>`; the two are separate
 * stores and are pruned separately.
 */
export async function runSessionCommand(
  verb: SessionVerb,
  config: AgentConfig,
  options: SessionCommandOptions,
): Promise<number> {
  const sessions = await summarizeSessions(config.sessionDir);

  if (verb === 'list') {
    const shown = options.limit !== undefined ? sessions.slice(0, options.limit) : sessions;
    if (options.json) {
      process.stdout.write(JSON.stringify({ sessions: shown, count: sessions.length }) + '\n');
    } else if (shown.length === 0) {
      process.stdout.write(`No sessions in ${config.sessionDir}.\n`);
    } else {
      for (const s of shown) {
        process.stdout.write(`${s.id}  ${String(s.bytes).padStart(6)}B  ${s.preview || '(empty)'}\n`);
      }
      process.stdout.write(`\n${sessions.length} session(s) in ${config.sessionDir}.\n`);
    }
    return 0;
  }

  // prune
  const keep = options.keep ?? config.sessionRetention;
  if (!keep || keep <= 0) {
    process.stderr.write(
      'Nothing to prune: pass --keep <n>, or run `nimbus config set sessionRetention <n>`.\n' +
        'Both mean "keep the newest n transcripts"; without one, every session is kept.\n',
    );
    return 1;
  }

  const doomed = sessions.slice(keep);
  if (doomed.length === 0) {
    const message = `Nothing to prune: ${sessions.length} session(s), keeping ${keep}.`;
    if (options.json) process.stdout.write(JSON.stringify({ pruned: 0, kept: sessions.length }) + '\n');
    else process.stdout.write(message + '\n');
    return 0;
  }

  // Transcripts are unrecoverable once gone, so this needs an explicit yes.
  if (!options.yes) {
    process.stderr.write(
      `Would delete ${doomed.length} of ${sessions.length} session(s), keeping the newest ${keep}.\n` +
        `Oldest to go: ${doomed[doomed.length - 1]!.id}\n` +
        `Re-run with --yes to confirm.\n`,
    );
    return 1;
  }

  const removed = pruneSessions(config.sessionDir, keep);
  if (options.json) process.stdout.write(JSON.stringify({ pruned: removed.length, kept: keep, removed }) + '\n');
  else process.stdout.write(`Pruned ${removed.length} session(s), kept the newest ${keep}.\n`);
  return 0;
}
