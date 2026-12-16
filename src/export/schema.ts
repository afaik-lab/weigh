// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from 'zod';
import { CORRECTION_LABELS } from '../corrections/schema.js';
import { CATEGORIES, evidenceSchema, SEVERITIES } from '../findings.js';

/**
 * The file `weigh corrections export` writes, and the eval harness reads.
 *
 * One shape for both, declared here, so the harness needs no converter. A
 * change to it is a change to the golden set, so it bumps the version.
 */

/** Names the file, so a reader can tell it apart from any other JSON. */
export const RULINGS_FORMAT = 'weigh-rulings';

/** The format's version. A reader refuses one it cannot read. */
export const RULINGS_VERSION = 1;

/**
 * The parts of a finding that show the code.
 *
 * Left out unless the tester asks for them. `body` and `evidence` are null
 * when the stored review was not found: the ledger keeps the path and line,
 * but not the rest.
 */
const exportedCodeSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive(),
  body: z.string().nullable(),
  evidence: z.array(evidenceSchema).nullable(),
  suggestion: z.string().nullable(),
});

const exportedFindingSchema = z.object({
  title: z.string().min(1),
  severity: z.enum(SEVERITIES),
  /** Null when the stored review was not found. The ledger does not keep it. */
  confidence: z.number().min(0).max(1).nullable(),
  category: z.enum(CATEGORIES),
  code: exportedCodeSchema.optional(),
});

export const exportedRulingSchema = z.object({
  /** The finding's id. The same finding has the same one in every export. */
  fingerprint: z.string().min(1),
  /** A hash of the repository's path, so entries group without naming it. */
  repo: z.string().min(1),
  ruling: z.object({
    label: z.enum(CORRECTION_LABELS),
    reason: z.string().nullable(),
    at: z.string().min(1),
  }),
  finding: exportedFindingSchema,
  review: z.object({
    id: z.string().min(1),
    /** The weigh that ran the review. Null for reviews from before it was recorded. */
    weigh: z.string().nullable(),
    model: z.string().nullable(),
    /** False when the stored review, or the finding in it, was not found. */
    found: z.boolean(),
  }),
});

export const rulingExportSchema = z
  .object({
    format: z.literal(RULINGS_FORMAT),
    version: z.literal(RULINGS_VERSION),
    exported: z.string().min(1),
    /** The weigh that wrote the file. */
    weigh: z.string().min(1),
    /** Whether the entries carry code. Checked against every entry. */
    code: z.boolean(),
    rulings: z.array(exportedRulingSchema),
  })
  .superRefine((file, ctx) => {
    // The flag is what the tester read before sending. An entry that says
    // otherwise means the file was edited by hand, and is refused.
    file.rulings.forEach((one, i) => {
      if ((one.finding.code !== undefined) === file.code) return;
      ctx.addIssue({
        code: 'custom',
        path: ['rulings', i, 'finding', 'code'],
        message: file.code ? 'missing, but the file says it carries code' : 'present, but the file says it carries no code',
      });
    });
  });

export type ExportedCodeJson = z.infer<typeof exportedCodeSchema>;
export type ExportedRulingJson = z.infer<typeof exportedRulingSchema>;
export type RulingExportJson = z.infer<typeof rulingExportSchema>;
