import type { Finding } from '../findings.js';
import type { OutcomeJson, ReconciledStatus } from './schema.js';

/** One finding from the last review, and what this one found of it. */
export class Outcome {
  constructor(
    /** The finding as the last review stored it. */
    readonly finding: Finding,
    readonly status: ReconciledStatus,
    /** One line a human can check the status against. */
    readonly reason: string,
    /**
     * What this run reported in its place.
     *
     * Present on a finding reported again, and on one restated after the code
     * under it moved. Absent is not the same as nothing having been found: an
     * `unverified` outcome has no restatement precisely because nobody looked.
     */
    readonly restatedAs?: Finding,
  ) {}

  /**
   * Whether the problem is still there.
   *
   * `superseded` counts, which is the whole point of having it: a finding whose
   * anchor changed without being addressed must not read as resolved.
   */
  get stands(): boolean {
    return this.status === 'open' || this.status === 'superseded';
  }

  toJSON(): OutcomeJson {
    return {
      id: this.finding.id,
      status: this.status,
      reason: this.reason,
      path: this.finding.path,
      line: this.finding.line,
      title: this.finding.title,
      ...(this.restatedAs && { restatedAs: this.restatedAs.id }),
    };
  }
}
