// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Must come before mem0ai/oss: it reads its telemetry switch at load time.
import './telemetry-off.js';
import { Memory } from 'mem0ai/oss';

type MemoryConfig = ConstructorParameters<typeof Memory>[0];

/**
 * mem0's `Memory`, minus the tracking id it creates even with telemetry off.
 *
 * Turning telemetry off stops the events, but not the id behind them: mem0
 * still writes a random `user_id` to ~/.mem0/config.json and copies it into a
 * `memory_migrations` collection in Qdrant, both from `_getTelemetryId` and
 * `_getNoticeTelemetryId`. Every other write to ~/.mem0 already checks the
 * switch. So while telemetry is off, those two return the id mem0 starts
 * with, "anonymous", and touch nothing.
 *
 * They are TypeScript-private, so they cannot be overridden as methods; they
 * are shadowed on the instance instead. That happens straight after `super()`,
 * which is in time: the constructor only starts initialisation, and that
 * awaits the vector store before it first asks for the id.
 */
export class UntrackedMemory extends Memory {
  constructor(config?: MemoryConfig) {
    super(config);
    if (UntrackedMemory._telemetryOff()) {
      const self = this as any;
      self._getTelemetryId = self._getNoticeTelemetryId = async () => this.telemetryId;
    }
  }

  // Read the same way mem0 reads it, so the two can never disagree.
  private static _telemetryOff(): boolean {
    return process.env.MEM0_TELEMETRY?.toLowerCase() === 'false';
  }
}
