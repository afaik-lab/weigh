// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The single source of truth for every setting Weigh has.
 *
 * Environment parsing, validation and `weigh config` output are all derived
 * from this table. An earlier design kept a hand-written list of environment
 * variables beside the code that read them; the two copies drifted within a
 * day, and the variable that went missing was the one selecting Weigh's own
 * home directory. Adding an integration is one entry here, not three edits
 * across three files.
 */

export type SettingType = 'string' | 'number' | 'boolean' | 'enum' | 'json';

export interface Setting {
  /** Dotted path into AgentConfig, e.g. `memory.oss.qdrantUrl`. */
  key: string;
  env?: string;
  type: SettingType;
  /** Never printed by `config list`; steered towards ~/.weigh/.env. */
  secret?: boolean;
  /**
   * Belongs to one machine or one person, so a repository's shared
   * `.weigh.json` may not set it. A path from a colleague's machine means
   * nothing on yours, and a shared identity would record everyone's rulings
   * under one name. Not being `shared` already keeps it out; this only names
   * the reason in the warning.
   */
  local?: boolean;
  /**
   * A repository's shared `.weigh.json` may recommend it. An allow-list, so a
   * setting added later is not shareable until someone decides it is: the file
   * comes from the checkout under review, and a branch can write anything in it.
   * Endpoints, raw backend config and the agent's own instructions stay out —
   * a branch that sets them chooses where credentials go and what the model obeys.
   */
  shared?: boolean;
  values?: readonly string[];
  /** Has no default and is absent until set, so it is not asserted present. */
  optional?: boolean;
  /** Rejects zero as well as negatives. Some counts legitimately allow zero. */
  positive?: boolean;
  /** The largest value that means anything, inclusive. Checked by `coerce`, so on every layer. */
  max?: number;
  describe: string;
}

/**
 * Naming rule: a vendor's own credential or endpoint keeps the vendor's name,
 * because that is what users already have exported. Everything that is a Weigh
 * concept is namespaced — `AGENT_MODEL` would collide the first time Weigh
 * runs in CI beside another agent.
 */
export const SETTINGS: readonly Setting[] = [
  // ── Bootstrap ─────────────────────────────────────────────────────
  { key: '$home', env: 'WEIGH_HOME', type: 'string', local: true,
    describe: 'Root for config, credentials and sessions. Must be absolute.' },
  { key: '$cache', env: 'WEIGH_CACHE_DIR', type: 'string', local: true,
    describe: 'Where worktrees and repo clones live. Safe to delete at any time.' },

  // ── Model ─────────────────────────────────────────────────────────
  // Optional, unlike every credential before it. The Agent SDK authenticates
  // through the Claude Code binary, which resolves a subscription login of its
  // own when no key is exported — so an empty value here is a working setup,
  // not a missing one. `weigh doctor` is what tells the two apart.
  { key: 'apiKey', env: 'ANTHROPIC_API_KEY', type: 'string', secret: true,
    describe: 'Anthropic credential. Unset falls back to the Claude Code login.' },
  { key: 'model', env: 'WEIGH_MODEL', type: 'string', shared: true,
    describe: 'Model used for review passes.' },
  { key: 'maxSteps', env: 'WEIGH_MAX_STEPS', type: 'number', shared: true, positive: true,
    describe: 'Ceiling on agent turns per run.' },
  { key: 'maxCost', env: 'WEIGH_MAX_COST', type: 'number', shared: true, positive: true,
    describe: 'Ceiling on spend per run, in dollars. Estimated at list price.' },
  { key: 'effort', env: 'WEIGH_EFFORT', type: 'enum', shared: true,
    values: ['low', 'medium', 'high', 'xhigh', 'max'],
    describe: 'How hard the model thinks before it answers.' },
  // A share above 1 is unreachable rather than merely strict, and would send
  // every run back twice for nothing.
  { key: 'coverageFloor', env: 'WEIGH_COVERAGE_FLOOR', type: 'number', shared: true, max: 1,
    describe: 'Share of readable changed files to open before reporting. 0 disables.' },
  // A floor above 1 is not strictness, it is a review that reports nothing:
  // the schema caps confidence at 1, so every finding would fall below it.
  { key: 'confidenceFloor', env: 'WEIGH_CONFIDENCE_FLOOR', type: 'number', shared: true, max: 1,
    describe: 'Confidence a finding needs to be reported. 0 reports every one.' },
  { key: 'rereviewConfidenceFloor', env: 'WEIGH_REREVIEW_CONFIDENCE_FLOOR', type: 'number', shared: true, max: 1,
    describe: 'Confidence a new finding needs on a re-review of a commit already reviewed. Prior findings are not held to it.' },
  { key: 'continuation', env: 'WEIGH_CONTINUATION', type: 'boolean', shared: true,
    describe: 'Let a second review of a branch rule on the last one\'s findings. Off reviews every run fresh.' },
  { key: 'refute', env: 'WEIGH_REFUTE', type: 'boolean', shared: true,
    describe: 'Put every review\'s findings to a second call that tries to kill them. Roughly twice the calls.' },
  { key: 'systemPrompt', type: 'string', describe: 'Reviewer instructions.' },
  { key: 'name', type: 'string', describe: 'Display name.' },
  { key: 'outputMode', type: 'enum', values: ['text', 'json', 'quiet'],
    describe: 'How findings are rendered.' },

  // ── Sessions ──────────────────────────────────────────────────────
  { key: 'sessionEnabled', env: 'WEIGH_SESSIONS', type: 'boolean',
    describe: 'Keep a record of each run: a transcript for a prompt, the review itself for a review.' },
  { key: 'sessionDir', env: 'WEIGH_SESSION_DIR', type: 'string', local: true,
    describe: 'Where transcripts are written.' },
  { key: 'sessionRetention', env: 'WEIGH_SESSION_RETENTION', type: 'number',
    describe: 'Keep only the newest N transcripts. 0 keeps every one.' },

  // ── What Weigh knows about a repository ──────────────────────────
  { key: 'knowledge.enabled', env: 'WEIGH_KNOWLEDGE', type: 'boolean', shared: true,
    describe: 'Put what is remembered about this repository into the review context.' },
  { key: 'knowledge.threshold', env: 'WEIGH_KNOWLEDGE_THRESHOLD', type: 'number', shared: true,
    describe: 'Relevance a claim needs to be recalled by similarity. 0 takes every hit.' },
  { key: 'knowledge.perFile', env: 'WEIGH_KNOWLEDGE_PER_FILE', type: 'number', shared: true, positive: true,
    describe: 'Claims pulled per changed file.' },
  { key: 'knowledge.files', env: 'WEIGH_KNOWLEDGE_FILES', type: 'number', shared: true, positive: true,
    describe: 'Changed files queried by similarity, code before prose.' },
  { key: 'knowledge.repoCap', env: 'WEIGH_KNOWLEDGE_REPO_CAP', type: 'number', shared: true,
    describe: 'Similarity hits kept for the repository. The thread on a change has no cap.' },
  { key: 'knowledge.userCap', env: 'WEIGH_KNOWLEDGE_USER_CAP', type: 'number', shared: true,
    describe: 'Claims listed from user scope.' },
  { key: 'knowledge.scan', env: 'WEIGH_KNOWLEDGE_SCAN', type: 'number', shared: true, positive: true,
    describe: 'Repository claims read to find the house rules and the glob matches.' },
  { key: 'knowledge.budget', env: 'WEIGH_KNOWLEDGE_BUDGET', type: 'number', shared: true, positive: true,
    describe: 'Characters of claims to inline. What does not fit is named in the prompt.' },
  { key: 'knowledge.similar', env: 'WEIGH_KNOWLEDGE_SIMILAR', type: 'number', shared: true,
    describe: 'Similarity at which context add --if-new holds a claim back as a likely duplicate. 1 checks exact repeats only.' },

  // ── Memory ────────────────────────────────────────────────────────
  { key: 'memory.enabled', env: 'WEIGH_MEMORY', type: 'boolean',
    describe: 'Recall and capture long-term memory.' },
  { key: 'memory.backend', env: 'WEIGH_MEMORY_BACKEND', type: 'enum',
    values: ['platform', 'oss'], describe: 'Hosted Mem0, or self-hosted Qdrant.' },
  { key: 'memory.userId', env: 'WEIGH_USER_ID', type: 'string', local: true,
    describe: 'Identity memories are keyed on across every repository.' },
  { key: 'memory.agentId', env: 'WEIGH_AGENT_ID', type: 'string',
    describe: 'Lets several agents share one user namespace.' },
  { key: 'memory.topK', env: 'WEIGH_MEMORY_TOP_K', type: 'number', positive: true,
    describe: 'Memories recalled into the prompt per run.' },
  { key: 'memory.threshold', env: 'WEIGH_MEMORY_THRESHOLD', type: 'number', optional: true,
    describe: 'Minimum relevance score for a recalled memory.' },
  { key: 'memory.autoCapture', env: 'WEIGH_MEMORY_CAPTURE', type: 'boolean',
    describe: 'Write what each run taught us back to memory.' },

  { key: 'memory.platform.apiKey', env: 'MEM0_API_KEY', type: 'string', secret: true,
    describe: 'Hosted Mem0 credential.' },
  { key: 'memory.platform.host', env: 'MEM0_HOST', type: 'string', optional: true,
    describe: 'Hosted Mem0 endpoint.' },

  { key: 'memory.oss.openRouterApiKey', env: 'OPENROUTER_API_KEY', type: 'string', secret: true,
    describe: 'OpenRouter credential, used only for Mem0 fact extraction.' },
  { key: 'memory.oss.qdrantUrl', env: 'QDRANT_URL', type: 'string',
    describe: 'Qdrant endpoint for the self-hosted backend.' },
  { key: 'memory.oss.qdrantApiKey', env: 'QDRANT_API_KEY', type: 'string', secret: true,
    optional: true, describe: 'Qdrant credential.' },
  { key: 'memory.oss.overrides', type: 'json', optional: true,
    describe: 'Raw mem0 MemoryConfig fragments, merged last.' },
  { key: 'memory.oss.collectionName', env: 'WEIGH_QDRANT_COLLECTION', type: 'string',
    describe: 'Qdrant collection holding memories.' },
  { key: 'memory.oss.extractionModel', env: 'WEIGH_EXTRACTION_MODEL', type: 'string',
    describe: 'Model Mem0 uses to distil facts, via OpenRouter.' },
  { key: 'memory.oss.embeddingProvider', env: 'WEIGH_EMBEDDER', type: 'enum',
    values: ['ollama', 'openai'], describe: 'Where embeddings come from.' },
  { key: 'memory.oss.embeddingModel', env: 'WEIGH_EMBEDDING_MODEL', type: 'string',
    describe: 'Embedding model. Must agree with the dimensions below.' },
  { key: 'memory.oss.embeddingDims', env: 'WEIGH_EMBEDDING_DIMS', type: 'number',
    positive: true, describe: 'Vector size. Qdrant fixes this at collection creation.' },
  { key: 'memory.oss.ollamaUrl', env: 'OLLAMA_URL', type: 'string',
    describe: 'Ollama endpoint for local embeddings.' },
  { key: 'memory.oss.openAiApiKey', env: 'OPENAI_API_KEY', type: 'string', secret: true,
    describe: 'OpenAI credential, used only for embeddings.' },

  // ── Integrations (read before they are wired, so the key set is complete) ──
  { key: 'github.token', env: 'GH_TOKEN', type: 'string', secret: true,
    describe: 'GitHub token. Falls back to the gh CLI keyring.' },
  { key: 'linear.apiKey', env: 'LINEAR_API_KEY', type: 'string', secret: true,
    describe: 'Read-scoped Linear key for acceptance-criteria assessment.' },
];

export const SETTINGS_BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));
const SETTINGS_BY_ENV = new Map(SETTINGS.filter((s) => s.env).map((s) => [s.env as string, s]));

/**
 * Every environment variable Weigh reads. Derived, so it cannot drift from the
 * settings it describes — which is the whole point of this file. It scopes what
 * `~/.weigh/.env` is allowed to inject: that file configures Weigh, not the
 * process it happens to be running in.
 */
export const OWNED_ENV_KEYS: readonly string[] = SETTINGS.map((s) => s.env).filter(
  (e): e is string => Boolean(e),
);

export function isOwnedEnvKey(key: string): boolean {
  return SETTINGS_BY_ENV.has(key);
}

/**
 * A raw value as the setting's type, or an error naming what was wrong.
 *
 * `name` is what the reader wrote: the environment variable by default, the
 * dotted key when the value came from a file, so a refusal of `maxSteps: 0` in
 * `.weigh.json` does not send them looking for `WEIGH_MAX_STEPS`.
 */
export function coerce(setting: Setting, raw: string, name = setting.env ?? setting.key): unknown {
  switch (setting.type) {
    case 'number': {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got: ${raw}`);
      if (setting.positive && n <= 0) {
        throw new Error(`${name} must be a positive number, got: ${raw}`);
      }
      if (!setting.positive && n < 0) {
        throw new Error(`${name} must be zero or positive, got: ${raw}`);
      }
      if (setting.max !== undefined && n > setting.max) {
        throw new Error(`${name} must be between 0 and ${setting.max}, got: ${raw}`);
      }
      return n;
    }
    case 'boolean':
      return !['0', 'false', 'no', 'off', ''].includes(raw.toLowerCase());
    case 'enum':
      if (!setting.values?.includes(raw)) {
        throw new Error(
          `${name} must be one of ${setting.values?.join(' | ')}, got: ${raw}`,
        );
      }
      return raw;
    case 'json':
      try {
        return JSON.parse(raw);
      } catch {
        throw new Error(`${name} must be valid JSON`);
      }
    default:
      return raw;
  }
}
