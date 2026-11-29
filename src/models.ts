// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { ensureDir, paths } from './paths.js';

/**
 * Which models a review can run on, and what the names people type mean.
 *
 * Two sources, and the order between them is the whole design. The authority
 * is the Claude Code binary, which knows what this account can actually reach;
 * the table below is a fallback for when it has not been asked recently. A
 * static list on its own goes wrong in a particular way — `opus` keeps meaning
 * the Opus that existed when the list was written, silently, long after a
 * newer one ships.
 *
 * What the binary returns is a *picker*, not a whitelist: `claude-opus-5` runs
 * fine while appearing nowhere in it. So it resolves names and lists options,
 * and never rejects one.
 */
export interface ModelOption {
  id: string;
  /** Short names that reach it. The id itself always does. */
  aliases: readonly string[];
  describe: string;
}

/** One row of what the binary offers. Mirrors the SDK's ModelInfo. */
export interface ModelRow {
  /** What to pass as the model. May be an alias such as `sonnet` or `opus[1m]`. */
  value: string;
  /** The canonical id it stands for, when the row names one. */
  resolvedModel?: string;
  displayName: string;
  description: string;
  supportedEffortLevels?: readonly string[];
}

/**
 * The fallback, used only until the binary has been asked once.
 *
 * Deliberately short. Every entry here is a claim that ages, so the list holds
 * the names worth guessing at offline and leaves the rest to the catalogue.
 */
export const MODELS: readonly ModelOption[] = [
  { id: 'claude-opus-5', aliases: ['opus', 'opus-5'],
    describe: 'Deepest reading, for changes where missing something is expensive.' },
  { id: 'claude-sonnet-5', aliases: ['sonnet', 'sonnet-5'],
    describe: 'The default. Investigates properly and finishes in about a minute.' },
  { id: 'claude-haiku-4-5', aliases: ['haiku', 'haiku-4-5'],
    describe: 'Cheapest, and measured returning empty reviews at full coverage.' },
];

/**
 * The bare names that float.
 *
 * `opus-5` asks for a version and should keep meaning that one forever.
 * `opus` asks for "the Opus you have", which is a different question, and is
 * the one the catalogue answers better than this file can.
 */
export const FLOATING = MODELS.map((m) => m.aliases[0]!);

/** Lowercased and stripped of separators, so `Opus 5` and `opus-5` agree. */
function normalise(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * A row's name without its variant suffix: `opus[1m]` is the `opus` row.
 *
 * Someone typing `opus` means "the Opus you have", and the row carrying that
 * is the one to hand them — including whichever context variant it names.
 */
function baseName(value: string): string {
  const bracket = value.indexOf('[');
  return bracket === -1 ? value : value.slice(0, bracket);
}

const STATIC_BY_NAME = new Map<string, string>();
for (const model of MODELS) {
  for (const name of [model.id, ...model.aliases]) STATIC_BY_NAME.set(normalise(name), model.id);
}

/**
 * Anything that names a Claude model, however a provider spells it.
 *
 * `claude-opus-5` on the first-party API, `anthropic.claude-opus-5` on
 * Bedrock, `claude-opus-4-5@20251101` on Vertex. An earlier version of this
 * checked `startsWith('claude-')`, which refused every Bedrock id and made
 * Weigh unusable there — the point is to tell a deliberate id from a typo,
 * and a prefix test was answering a different question.
 */
function looksLikeModelId(name: string): boolean {
  return /claude[-.]/i.test(name);
}

/**
 * What the Claude Code binary says this account can reach, cached on disk.
 *
 * Cached because asking costs a subprocess — measured at 845ms — and resolving
 * a model name happens on every config load. The cache is refreshed in the
 * background by runs that were spawning a subprocess anyway, so it tracks new
 * releases without anyone having to ask it to.
 */
export class ModelCatalogue {
  private constructor(
    readonly rows: readonly ModelRow[],
    readonly fetchedAt: number | undefined,
  ) {}

  private static _memo: ModelCatalogue | undefined;

  static file(): string {
    return join(paths.cache(), 'models.json');
  }

  /** The cache, or an empty catalogue. Memoised: this is on the config path. */
  static load(): ModelCatalogue {
    if (ModelCatalogue._memo) return ModelCatalogue._memo;
    try {
      const raw = JSON.parse(readFileSync(ModelCatalogue.file(), 'utf-8'));
      ModelCatalogue._memo = new ModelCatalogue(raw.rows ?? [], raw.fetchedAt);
    } catch {
      // No cache, or one written by a version that shaped it differently.
      // Either way the static table carries the run.
      ModelCatalogue._memo = new ModelCatalogue([], undefined);
    }
    return ModelCatalogue._memo;
  }

  static empty(): ModelCatalogue {
    return new ModelCatalogue([], undefined);
  }

  static of(rows: readonly ModelRow[], fetchedAt?: number): ModelCatalogue {
    return new ModelCatalogue(rows, fetchedAt);
  }

  /** Asks the binary. Spawns a subprocess, so never on the config path. */
  static async fetch(): Promise<ModelRow[]> {
    const q = query({
      prompt: 'unused',
      options: { settingSources: [], disallowedTools: ['*'], permissionMode: 'dontAsk', maxTurns: 1 },
    });
    try {
      // Answered before the stream is consumed, so no turn is ever run and
      // nothing is spent.
      return (await q.supportedModels()) as ModelRow[];
    } finally {
      await q.interrupt?.().catch(() => {});
    }
  }

  save(): void {
    ensureDir(paths.cache());
    writeFileSync(ModelCatalogue.file(), JSON.stringify({ fetchedAt: this.fetchedAt, rows: this.rows }, null, 2));
    ModelCatalogue._memo = this;
  }

  get empty(): boolean {
    return this.rows.length === 0;
  }

  /** Milliseconds since it was fetched, or undefined if it never was. */
  ageMs(now = Date.now()): number | undefined {
    return this.fetchedAt === undefined ? undefined : now - this.fetchedAt;
  }

  /**
   * The id to run, for a name the catalogue recognises.
   *
   * Three passes, in falling order of how exactly the name was given. Each
   * completes across every row before the next begins, so a loose match never
   * beats an exact one further down the list.
   */
  resolve(name: string): string | undefined {
    const wanted = normalise(name);

    // A row named outright. `value` is what the SDK documents as the thing to
    // pass, so it is handed back verbatim rather than swapped for the
    // canonical id — the variant in `opus[1m]` is part of the ask.
    for (const row of this.rows) {
      if (normalise(row.value) === wanted) return row.value;
    }

    // A canonical id, handed back as given. Not swapped for the row's `value`,
    // because several rows can name the same model — `default` and `opus[1m]`
    // both resolve to the same Opus — and picking between them would turn an
    // exact request into a guess. `default` in particular names a preference
    // rather than a model, and could move underneath the caller.
    for (const row of this.rows) {
      if (row.resolvedModel && normalise(row.resolvedModel) === wanted) return name;
    }

    // A row's name without its variant suffix: `opus` reaches `opus[1m]`.
    for (const row of this.rows) {
      if (normalise(baseName(row.value)) === wanted) return row.value;
    }

    return undefined;
  }

  /** The effort levels a model accepts, when the catalogue knows. */
  effortLevels(model: string): readonly string[] | undefined {
    const wanted = normalise(model);
    const row = this.rows.find(
      (r) => normalise(r.value) === wanted || (r.resolvedModel && normalise(r.resolvedModel) === wanted),
    );
    return row?.supportedEffortLevels;
  }

  /** One line per option, for `weigh models`, `--help` and the error below. */
  describe(): string {
    if (this.empty) {
      const width = Math.max(...MODELS.map((m) => m.id.length));
      return MODELS.map((m) => `  ${m.id.padEnd(width)}  (${m.aliases[0]})`).join('\n');
    }
    const width = Math.max(...this.rows.map((r) => r.value.length));
    return this.rows.map((r) => `  ${r.value.padEnd(width)}  ${r.displayName}`).join('\n');
  }
}

/** Convenience for callers that only want the list as text. */
export function describeModels(catalogue: ModelCatalogue = ModelCatalogue.load()): string {
  return catalogue.describe();
}

/**
 * The id to run, for whatever the user typed.
 *
 * The catalogue first, so a short name means whatever the binary currently
 * says it means — that is what stops `opus` pinning itself to the Opus that
 * existed when this file was written. The static table second, for a machine
 * that has never fetched one. And anything that reads as a Claude model id is
 * passed through untouched, because the catalogue is a picker rather than a
 * whitelist and refusing what it omits would refuse ids that work.
 */
export function resolveModel(name: string, catalogue: ModelCatalogue = ModelCatalogue.load()): string {
  const live = catalogue.resolve(name);
  if (live) return live;

  const known = STATIC_BY_NAME.get(normalise(name));
  if (known) return known;

  if (looksLikeModelId(name)) return name;

  throw new Error(
    `Unknown model: ${name}\n\nAvailable models:\n${catalogue.describe()}\n\n` +
      'Any Claude model id is accepted in full, including provider-prefixed ones.\n' +
      'Run `weigh models` to refresh this list from your Claude Code install.',
  );
}

/**
 * Brings the cache up to date off a run that was already happening.
 *
 * Fire and forget, and deliberately unawaited: `supportedModels()` answers
 * before the stream is consumed, so asking costs nothing on a subprocess that
 * exists anyway. This is what keeps a short name pointing at the current
 * model without anyone running a command to make it so.
 */
export function refreshCatalogue(q: { supportedModels(): Promise<unknown> }, now = Date.now()): void {
  const age = ModelCatalogue.load().ageMs(now);
  if (age !== undefined && age < STALE_AFTER_MS) return;

  void q
    .supportedModels()
    .then((rows) => ModelCatalogue.of(rows as ModelRow[], now).save())
    // A catalogue that will not refresh is not a reason to fail a review.
    .catch(() => {});
}

/** A day. Long enough to cost nothing, short enough to catch a release. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Whether the cache is old enough to be worth refreshing. */
export function isStale(catalogue: ModelCatalogue = ModelCatalogue.load(), now = Date.now()): boolean {
  const age = catalogue.ageMs(now);
  return age === undefined || age >= STALE_AFTER_MS;
}
