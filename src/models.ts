/**
 * The models a review can run on, and the names that reach them.
 *
 * The ids are exact strings with no room to guess: `claude-opus-5` works and
 * `opus-5`, `claude-opus5` and `claude-opus-5-20260101` do not. Getting one
 * wrong used to fail somewhere inside the SDK, after a subprocess had started,
 * with a message about the id rather than a list of the ones that exist — so
 * finding the right name meant guessing repeatedly against a slow error.
 *
 * Two things fix that here: short names resolve to full ids, so `-m opus` is
 * enough, and a name that resolves to nothing is refused immediately with the
 * whole list. Neither requires remembering the exact string.
 */
export interface ModelOption {
  id: string;
  /** Short names that reach it. The id itself always does. */
  aliases: readonly string[];
  describe: string;
}

export const MODELS: readonly ModelOption[] = [
  {
    id: 'claude-opus-5',
    aliases: ['opus', 'opus-5', 'opus5'],
    describe: 'Deepest reading. Use when the change is subtle or the cost of missing something is high.',
  },
  {
    id: 'claude-sonnet-5',
    aliases: ['sonnet', 'sonnet-5', 'sonnet5'],
    describe: 'The default. Investigates properly and finishes a real review in about a minute.',
  },
  {
    id: 'claude-haiku-4-5',
    aliases: ['haiku', 'haiku-4-5', 'haiku45'],
    describe: 'Cheapest. Measured returning schema-invalid output and empty reviews at full coverage — smoke tests only.',
  },
  {
    id: 'claude-opus-4-8',
    aliases: ['opus-4-8', 'opus48'],
    describe: 'The previous Opus. Here for comparison against a run that used it.',
  },
];

/** Lowercased and stripped of separators, so `Opus 5` and `opus-5` agree. */
function normalise(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const BY_NAME = new Map<string, string>();
for (const model of MODELS) {
  for (const name of [model.id, ...model.aliases]) BY_NAME.set(normalise(name), model.id);
}

/** One line per model, for `--help` and for the error below. */
export function describeModels(): string {
  const width = Math.max(...MODELS.map((m) => m.id.length));
  return MODELS.map((m) => `  ${m.id.padEnd(width)}  ${m.aliases[0] ? `(${m.aliases[0]})` : ''}`).join('\n');
}

/**
 * The full id for whatever the user typed.
 *
 * Unknown names that still look like Claude model ids are passed through
 * rather than refused: this table is written against the models that exist
 * today, and a release that postdates it should not need a code change to be
 * usable. Anything else is a typo, and is worth failing on before a
 * subprocess starts.
 */
export function resolveModel(name: string): string {
  const known = BY_NAME.get(normalise(name));
  if (known) return known;
  if (name.startsWith('claude-')) return name;

  throw new Error(
    `Unknown model: ${name}\n\nAvailable models:\n${describeModels()}\n\n` +
      'A newer Claude model not listed here is accepted as its full id.',
  );
}
