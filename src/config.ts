// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { existsSync, readFileSync } from 'fs';
import { userInfo } from 'os';
import { join } from 'path';
import { paths } from './paths.js';
import { resolveModel } from './models.js';
import { SETTINGS, SETTINGS_BY_KEY, coerce, isOwnedEnvKey } from './settings.js';

export type MemoryBackendName = 'platform' | 'oss';
/** Mirrors the SDK's EffortLevel, restated so AgentConfig owns its own types. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type EmbedderProvider = 'ollama' | 'openai';

/**
 * Per-provider embedder defaults. Model and dimensions travel together — Qdrant
 * fixes the vector size when it creates a collection, so a mismatch is not a
 * tuning error, it is a hard failure on first write.
 */
const EMBEDDER_DEFAULTS: Record<EmbedderProvider, { model: string; dims: number }> = {
  ollama: { model: 'nomic-embed-text', dims: 768 },
  openai: { model: 'text-embedding-3-small', dims: 1536 },
};

export interface MemorySettings {
  enabled: boolean;
  backend: MemoryBackendName;
  /** Long-term identity — the axis memories are keyed on across sessions. */
  userId: string;
  /** Which agent wrote a memory, so several agents can share a user namespace. */
  agentId: string;
  /** How many memories to pull into the system prompt before a run. */
  topK: number;
  /** Minimum relevance score for recalled memories, when the backend supports it. */
  threshold?: number;
  /** Write each completed run to memory without the model having to ask. */
  autoCapture: boolean;
  platform: {
    apiKey: string;
    host?: string;
  };
  oss: {
    collectionName: string;
    /** Qdrant endpoint. Bring one up with `docker compose up -d qdrant`. */
    qdrantUrl: string;
    qdrantApiKey?: string;
    openRouterApiKey: string;
    extractionModel: string;
    /** Where embeddings come from. Defaults to local Ollama — no key, no egress. */
    embeddingProvider: EmbedderProvider;
    /** Empty means "use the provider default"; resolved before loadConfig returns. */
    embeddingModel: string;
    /** Zero means "use the provider default". Must match the embedding model. */
    embeddingDims: number;
    ollamaUrl: string;
    openAiApiKey: string;
    /** Raw mem0ai/oss MemoryConfig fragments, merged last. */
    overrides?: Record<string, any>;
  };
}

/**
 * What reaches a review out of what Weigh knows, and how it is found.
 *
 * Every number here is provisional and every one is a setting, because a
 * retrieval design is only as good as its measurements: `weigh context recall`
 * prints exactly what these let through for the change in front of you, which
 * is how they get picked against real claims rather than from a design.
 */
export interface KnowledgeSettings {
  /**
   * Put what is remembered about this repository into the review context.
   *
   * Separate from `memory.enabled`, which turns the store off entirely. This
   * says whether a review is told what the repository is like — off, memory
   * still works and `weigh context` still reads and writes it.
   */
  enabled: boolean;
  /** Relevance a proximity hit needs before it is worth the context it costs. */
  threshold: number;
  /** Claims pulled per changed-file query. */
  perFile: number;
  /** Changed files queried by proximity, code first. */
  files: number;
  /** Proximity hits kept across repository scope. The thread on a change has no cap. */
  repoCap: number;
  /** Claims listed from user scope. */
  userCap: number;
  /** Repository claims enumerated for the always-injected and glob mechanisms. */
  scan: number;
  /** Characters of claims to inline. What does not fit is named, not dropped. */
  budget: number;
  /** Similarity at which `context add --if-new` holds a claim back as a likely duplicate. */
  similar: number;
}

export interface AgentConfig {
  apiKey: string;
  model: string;
  name: string;
  systemPrompt: string;
  maxSteps: number;
  maxCost: number;
  /** How deeply the model reasons before answering. */
  effort: Effort;
  /**
   * Share of readable changed files a review must open before it may report.
   * 0 disables the floor; 1 demands every one.
   */
  coverageFloor: number;
  /**
   * Confidence a finding needs before it is reported. 0 reports every one.
   *
   * Withheld findings are kept and shown as suppressed, not deleted — the
   * point of a floor you set by hand is being able to see what fell below it.
   */
  confidenceFloor: number;
  /**
   * Confidence a new finding needs on a re-review: the same commit reviewed
   * again because people ruled on its findings since.
   *
   * Only new findings are held to it. A re-review is there to weigh what was
   * said about the last review's findings, and code read once already yields
   * a fresh batch of small findings every time it is read again. Withheld
   * findings are shown as suppressed, like the confidence floor's.
   */
  rereviewConfidenceFloor: number;
  /**
   * Whether a review of a branch that has been reviewed before continues it.
   *
   * On, a second review is handed the last one's findings and rules on them
   * instead of restating them. Off, every review is judged on its own: the
   * record is still written, and nothing reads it.
   */
  continuation: boolean;
  /**
   * Whether every review puts its findings to a refute pass.
   *
   * The standing form of `--refute`, for someone who has decided the trade
   * once: fewer false positives, roughly twice the calls. `--no-refute` turns
   * it off for one run.
   */
  refute: boolean;
  sessionDir: string;
  sessionEnabled: boolean;
  /** Keep only the newest N transcripts; 0 keeps every one. */
  sessionRetention: number;
  outputMode: 'text' | 'json' | 'quiet';
  knowledge: KnowledgeSettings;
  memory: MemorySettings;
  github: { token: string };
  linear: { apiKey: string };
}

// ── Credentials ─────────────────────────────────────────────────────

/** Minimal KEY=VALUE parser: no interpolation, no exports, no surprises. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Loads `~/.weigh/.env` into the environment, filling gaps only.
 *
 * This is not a separate precedence layer — it is how you persist environment
 * variables locally, so CI, which sets them for real, needs no such file. A
 * value already in the environment therefore wins.
 *
 * It writes into `process.env` rather than staying private so that anything
 * Weigh spawns (`git`, `gh`) inherits the same credentials, and it only sets
 * variables Weigh owns: this file configures Weigh, not the whole process.
 */
export function loadWeighEnv(): { loaded: string[]; from: string | null } {
  const file = paths.envFile();
  if (!existsSync(file)) return { loaded: [], from: null };

  const loaded: string[] = [];
  for (const [key, value] of Object.entries(parseEnvFile(readFileSync(file, 'utf-8')))) {
    if (!isOwnedEnvKey(key)) continue;
    if (process.env[key] !== undefined && process.env[key] !== '') continue;
    process.env[key] = value;
    loaded.push(key);
  }
  return { loaded, from: file };
}

// ── Defaults ────────────────────────────────────────────────────────

function defaultUserId(): string {
  try {
    return process.env.USER || userInfo().username || 'default';
  } catch {
    return 'default';
  }
}

const DEFAULTS: AgentConfig = {
  apiKey: '',
  model: 'claude-sonnet-5',
  name: 'weigh',
  // The chat path's instructions. `weigh review` has its own, in Reviewer —
  // this one only has to describe a read-only agent honestly, since a prompt
  // promising file edits to an agent that cannot edit produces confident
  // claims about work it never did.
  systemPrompt: [
    'You are a code reviewer with read-only access to a repository.',
    '',
    'Repository under review: {repoRoot}',
    '',
    'You can read files and search them by glob and by regex. You cannot modify',
    'anything and you cannot run commands — propose changes as suggested patches',
    'rather than describing them as done.',
    '',
    'Guidelines:',
    '- Investigate before judging: read the definition, the callers, and the tests.',
    '- Cite file and line for every claim you make.',
    '- Prefer grep and glob over guessing at file locations.',
    '- Say plainly when the evidence is insufficient rather than inferring.',
  ].join('\n'),
  // A review is not a chat turn, and a ceiling of 20 cut real reviews off
  // mid-read to report on whatever they had. Both of these are backstops
  // rather than budgets: they exist to stop a run that has lost its way, and
  // a review that reaches either one has already failed.
  maxSteps: 60,
  // $1 stopped a fresh 56-file review on Sonnet before it finished, and on
  // Opus a 50-file review runs $5 to $11. Five fits the default model with
  // room to spare and is still low enough to stop a run that is looping.
  maxCost: 5.0,
  // Review is the case effort was made for: the work is judging whether code
  // is correct, which is reasoning rather than retrieval, and the failure it
  // guards against — a confident finding about code half-understood — is the
  // expensive one. `high` is the model default; this says so out loud so that
  // lowering it is a decision rather than a drift.
  effort: 'high',
  // Enough to catch the failure this exists for — measured runs reporting after
  // four reads of a fifty-five file diff — without demanding a full read of
  // every branch. Deleted, binary and generated files are excluded from the
  // denominator, so this is a share of what could actually inform the review.
  coverageFloor: 0.6,
  // Off. Every other default here is a judgement Weigh is entitled to make;
  // this one is not. A confidence floor says which of the model's own doubts
  // are worth acting on, and that threshold has to be set against findings
  // from the repository it will run on — a number picked here would be a
  // guess applied to everyone.
  confidenceFloor: 0,
  // On, unlike the confidence floor. That floor is a judgement about the
  // model's doubts on a first reading, and has to be set per repository. This
  // one is about a second reading of code that has not changed, where a new
  // finding is the exception, and without a bar the loop of ruling and
  // re-reviewing never settles.
  rereviewConfidenceFloor: 0.8,
  // On. A review of a branch nobody has reviewed before is unaffected, and one
  // that has is worth less without it: the reader wants to know what became of
  // the findings they already read.
  continuation: true,
  // Off, for the reason the flag is: it roughly doubles what a review costs,
  // and a review is useful without it.
  refute: false,
  // Resolved lazily below — the default must follow WEIGH_HOME, and a literal
  // here would write transcripts into whatever repo you happened to run in.
  sessionDir: '',
  sessionEnabled: true,
  // Unlimited by default — transcripts are small, and silently deleting the
  // only local record of a run should be something you opt into.
  sessionRetention: 0,
  outputMode: 'text',
  // Provisional, every one of them, and said out loud rather than presented as
  // judgement: these are the numbers the 3.4 design refused to pick from a
  // document. They are a starting point for `weigh context recall` to be read
  // against, not a calibration. What is known so far: an unrelated glossary
  // claim came back at 0.406 against a hunk it had nothing to do with, which is
  // the one measurement the threshold below rests on. That 0.406 was mem0's
  // blended score, read before searches reported the similarity apart from it.
  // The threshold is now compared with the similarity, so it was set against
  // a different number. Left at 0.45 until `weigh context recall` is read again.
  knowledge: {
    enabled: true,
    threshold: 0.45,
    perFile: 3,
    files: 12,
    repoCap: 10,
    userCap: 5,
    scan: 200,
    // ~2k tokens. The diff's budget is a hundred times this, and rightly: the
    // change is what is being reviewed, and these are the notes in the margin.
    budget: 8_000,
    // Measured on this repository's 30 claims, vector similarity of a
    // statement against the held claim: reworded duplicates 0.79 – 0.89,
    // related but different claims 0.71 – 0.74, unrelated 0.68 and below. Set
    // nearer the related end, because a claim held back costs one question and
    // a duplicate written costs every review that recalls it.
    similar: 0.75,
  },
  memory: {
    enabled: true,
    // Auto-detected below: the hosted platform when a Mem0 key is present,
    // otherwise the self-hosted store.
    backend: 'platform',
    userId: '',
    agentId: 'weigh',
    topK: 8,
    // Off. What this captured was an LLM's extraction of a whole conversation,
    // stored untyped and unverifiable — nothing downstream can read it, and a
    // review cannot check a claim with no evidence attached. Knowledge about a
    // repository is written deliberately now, through `weigh context`, which
    // validates a shape and demands a citation. The setting stays for anyone
    // who wants the prompt path to keep a loose memory of its own.
    autoCapture: false,
    platform: { apiKey: '' },
    oss: {
      collectionName: 'weigh',
      qdrantUrl: 'http://localhost:6333',
      // The one thing still reached through OpenRouter, and only because Mem0's
      // extractor wants a chat model of its own. Unset now leaves the oss
      // backend without an extractor, rather than borrowing the agent's key —
      // the agent no longer has one to lend.
      openRouterApiKey: '',
      extractionModel: 'openai/gpt-4o-mini',
      // Local by default: `docker compose up -d` provides this, and the
      // alternative would mean a second vendor key for embeddings alone.
      embeddingProvider: 'ollama',
      embeddingModel: '',
      embeddingDims: 0,
      ollamaUrl: 'http://localhost:11434',
      openAiApiKey: '',
    },
  },
  github: { token: '' },
  linear: { apiKey: '' },
};

// ── Layering ────────────────────────────────────────────────────────

/**
 * Lowest to highest precedence.
 *
 *   default  <  <repo>/.weigh.json  <  ~/.weigh/config.json  <  environment  <  flag
 *
 * The repository's file is the team's recommendation, committed beside the
 * code: the confidence floor, refute, effort — choices that belong to a
 * repository rather than to Weigh. It sits under everything personal, so a
 * developer's own file, environment and flags still have the last word.
 *
 * It is read from the checkout being reviewed, so on a branch it is that
 * branch's copy. Locally that is the developer's own run on their own quota.
 * CI is where it is not, and CI brings its own configuration — environment
 * and flags, which outrank it.
 *
 * It may set only the settings marked `shared`: never a secret, anything
 * `local` to one machine or person, an endpoint credentials are sent to, or
 * the agent's instructions.
 */
export type Source = 'default' | 'repo' | 'file' | 'env' | 'flag';

/** The shared file's name, at the repository root. */
export const REPO_CONFIG_FILE = '.weigh.json';

export interface Resolved {
  key: string;
  value: unknown;
  source: Source;
}

function flatten(obj: any, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else if (v !== undefined) out[key] = v;
  }
  return out;
}

/** Rebuilds the nested config object from resolved dotted keys. */
function toNested(values: Map<string, Resolved>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const { key, value } of values.values()) {
    if (key.startsWith('$')) continue; // bootstrap-only, not part of AgentConfig
    const parts = key.split('.');
    let node = out;
    for (const part of parts.slice(0, -1)) node = node[part] ??= {};
    node[parts.at(-1)!] = value;
  }
  return out;
}

export interface LoadResult {
  config: AgentConfig;
  warnings: string[];
  /** Where each setting's value came from, for `weigh config list`. */
  provenance: Map<string, Source>;
  /**
   * Warnings `loadConfig` does not throw on, even ones that say a value is
   * wrong: those about a repository's `.weigh.json`. The file comes from the
   * checkout, so one bad value in it would otherwise stop every command run
   * there. The value is dropped instead, as an unknown or secret key is.
   */
  advisory: ReadonlySet<string>;
}

/**
 * Resolves settings through the layers and fills in the defaults that can only
 * be computed once the layers have settled.
 *
 * Unknown keys warn rather than being ignored: a silently dropped
 * `sessionRetension` is indistinguishable from a setting that does not work.
 */
export interface LoadOptions {
  skipApiKey?: boolean;
  /** The repository whose `.weigh.json` to read. Absent outside one. */
  repoRoot?: string;
}

/**
 * What a repository's shared file may set: the settings marked `shared`. The
 * rest is dropped with a warning, as an unknown key is, rather than refusing
 * the file — one stray key should not stop every developer's run.
 */
function shareable(data: Record<string, unknown>, origin: string, warnings: string[]): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    const setting = SETTINGS_BY_KEY.get(key);
    if (setting?.secret) {
      warnings.push(`${origin}: "${key}" is a secret, and a shared file is no place for one — ignored`);
    } else if (setting?.local) {
      warnings.push(`${origin}: "${key}" belongs to one machine or person, so a shared file cannot set it — ignored`);
    } else if (setting && !setting.shared) {
      warnings.push(`${origin}: "${key}" is not one a repository may set — ignored`);
    } else {
      kept[key] = value;
    }
  }
  return kept;
}

export function loadConfigDetailed(overrides: Partial<AgentConfig> = {}, opts?: LoadOptions): LoadResult {
  loadWeighEnv();

  const values = new Map<string, Resolved>();
  const warnings: string[] = [];
  const advisory = new Set<string>();
  const set = (key: string, value: unknown, source: Source) => values.set(key, { key, value, source });

  for (const [key, value] of Object.entries(flatten(DEFAULTS))) set(key, value, 'default');

  const apply = (data: Record<string, unknown>, source: Source, origin: string) => {
    for (const [key, raw] of Object.entries(data)) {
      const setting = SETTINGS_BY_KEY.get(key);
      if (!setting) {
        warnings.push(`${origin}: unknown setting "${key}" — ignored`);
        continue;
      }
      // A JSON layer hands over real numbers and booleans. They go through
      // `coerce` as text too, so `maxSteps: 0` in `.weigh.json` is refused
      // just as `WEIGH_MAX_STEPS=0` is, whichever layer it arrives through.
      const checked = typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : raw;
      try {
        set(key, typeof checked === 'string' ? coerce(setting, checked, key) : checked, source);
      } catch (err: any) {
        if (source === 'repo') {
          const warning = `${origin}: ${err.message} — ignored`;
          warnings.push(warning);
          advisory.add(warning);
        } else {
          warnings.push(`${origin}: ${err.message}`);
        }
      }
    }
  };

  if (opts?.repoRoot) {
    const shared = join(opts.repoRoot, REPO_CONFIG_FILE);
    if (existsSync(shared)) {
      try {
        apply(shareable(flatten(JSON.parse(readFileSync(shared, 'utf-8'))), shared, warnings), 'repo', shared);
      } catch (err: any) {
        warnings.push(`${shared}: ${err.message}`);
      }
    }
  }

  const file = paths.config();
  if (existsSync(file)) {
    try {
      apply(flatten(JSON.parse(readFileSync(file, 'utf-8'))), 'file', file);
    } catch (err: any) {
      warnings.push(`${file}: ${err.message}`);
    }
  }

  for (const setting of SETTINGS) {
    if (!setting.env) continue;
    const raw = process.env[setting.env];
    if (raw === undefined || raw === '') continue;
    try {
      set(setting.key, coerce(setting, raw), 'env');
    } catch (err: any) {
      warnings.push(err.message);
    }
  }

  // Overrides are validated like every other layer. The schema is asserted
  // complete against the defaults, so anything unrecognised here is a typo
  // rather than a legitimate field.
  apply(flatten(overrides), 'flag', 'override');

  const config = toNested(values) as unknown as AgentConfig;

  // Derived defaults: each depends on a layer having already been applied, so
  // none of them can live in the DEFAULTS table above.
  if (!config.sessionDir) config.sessionDir = paths.sessions();
  if (!config.memory.userId) config.memory.userId = defaultUserId();

  // No Mem0 key anywhere, and nothing pinned a backend: the self-hosted store
  // is the only one that can work.
  const backendPinned = values.get('memory.backend')?.source !== 'default';
  if (!backendPinned && !config.memory.platform.apiKey) config.memory.backend = 'oss';

  // Short names reach a model here rather than at the call site, so `-m opus`,
  // WEIGH_MODEL and config.json all behave the same way — and a typo is
  // refused before a subprocess starts.
  try {
    config.model = resolveModel(config.model);
  } catch (err: any) {
    warnings.push(err.message);
  }

  const embedder = EMBEDDER_DEFAULTS[config.memory.oss.embeddingProvider];
  if (!config.memory.oss.embeddingModel) config.memory.oss.embeddingModel = embedder.model;
  if (!config.memory.oss.embeddingDims) config.memory.oss.embeddingDims = embedder.dims;

  // No throw for a missing key. The Agent SDK authenticates through the
  // Claude Code binary, which falls back to a subscription login the shell
  // knows nothing about — so a key is one way to be authenticated, not the
  // way, and refusing to start without one would reject a working machine.
  // `skipApiKey` survives as a no-op parameter for callers that passed it.
  void opts;

  // Exported, because the SDK reads the environment and nothing hands it
  // `config.apiKey`. `~/.weigh/.env` reaches it by the same route, through
  // loadWeighEnv above; the config file had no such side effect, so
  // `weigh config set apiKey …` wrote a value that was inert while doctor
  // reported the machine as authenticated. Assigned only when nothing is
  // already exported, so the env layer still wins — the same precedence the
  // layering table states everywhere else.
  if (config.apiKey && !process.env.ANTHROPIC_API_KEY) {
    process.env.ANTHROPIC_API_KEY = config.apiKey;
  }

  const provenance = new Map([...values.values()].map((r) => [r.key, r.source]));
  return { config, warnings, provenance, advisory };
}

/** Throws on the first validation problem, so callers need not inspect warnings. */
export function loadConfig(overrides: Partial<AgentConfig> = {}, opts?: LoadOptions): AgentConfig {
  const { config, warnings, advisory } = loadConfigDetailed(overrides, opts);
  const fatal = warnings.find(
    (w) => !advisory.has(w) && (w.includes('must be') || w.startsWith('Unknown model:')),
  );
  if (fatal) throw new Error(fatal);
  return config;
}
