import { readFileSync, existsSync } from 'fs';
import { userInfo } from 'os';
import { paths } from './paths.js';

function positiveNumber(name: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive number, got: ${JSON.stringify(raw)}`);
  }
  return n;
}

function boolEnv(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  return !['0', 'false', 'no', 'off', ''].includes(raw.toLowerCase());
}

export type MemoryBackendName = 'platform' | 'oss';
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

export interface AgentConfig {
  apiKey: string;
  model: string;
  name: string;
  systemPrompt: string;
  maxSteps: number;
  maxCost: number;
  sessionDir: string;
  sessionEnabled: boolean;
  /** Keep only the newest N transcripts; 0 keeps every one. */
  sessionRetention: number;
  outputMode: 'text' | 'json' | 'quiet';
  memory: MemorySettings;
}

function defaultUserId(): string {
  try {
    return process.env.USER || userInfo().username || 'default';
  } catch {
    return 'default';
  }
}

const DEFAULTS: AgentConfig = {
  apiKey: '',
  model: 'anthropic/claude-sonnet-4.6',
  name: 'nimbus',
  systemPrompt: [
    'You are a coding assistant with access to tools for reading, writing, editing, and searching files, and running shell commands.',
    '',
    'Current working directory: {cwd}',
    '',
    'Guidelines:',
    '- Use your tools proactively. Explore the codebase to find answers instead of asking the user.',
    '- Keep working until the task is fully resolved before responding.',
    '- Do not guess or make up information — use your tools to verify.',
    '- Be concise and direct.',
    '- Show file paths clearly when working with files.',
    '- Prefer grep and glob tools over shell commands for file search.',
    '- When editing code, make minimal targeted changes consistent with the existing style.',
    '',
    'Memory:',
    '- Durable facts about this user are recalled for you automatically and appear above as "Memories".',
    '- Use memory_search when you need something older or more specific than what was recalled.',
    '- Use memory_add for a durable preference, decision, or fact the user would expect you to know next',
    '  session. Do not record transient details — file contents, command output, or this task\'s scratch work.',
  ].join('\n'),
  maxSteps: 20,
  maxCost: 1.0,
  // Resolved lazily below — the default must follow NIMBUS_HOME, and a literal
  // here would write transcripts into whatever repo you happened to run in.
  sessionDir: '',
  sessionEnabled: true,
  // Unlimited by default — transcripts are small, and silently deleting the
  // only local record of a run should be something you opt into.
  sessionRetention: 0,
  outputMode: 'text',
  memory: {
    enabled: true,
    // Auto-detected below: the hosted platform when a Mem0 key is present,
    // otherwise the self-hosted store.
    backend: 'platform',
    userId: defaultUserId(),
    agentId: 'nimbus',
    topK: 8,
    autoCapture: true,
    platform: { apiKey: '' },
    oss: {
      collectionName: 'nimbus',
      qdrantUrl: 'http://localhost:6333',
      openRouterApiKey: '',
      // Fact extraction rides on the OpenRouter key the agent already has.
      extractionModel: 'openai/gpt-4o-mini',
      // Local by default: `docker compose up -d` provides this, and OpenRouter
      // serves no embeddings, so the alternative would mean a second vendor key.
      embeddingProvider: 'ollama',
      embeddingModel: '',
      embeddingDims: 0,
      ollamaUrl: 'http://localhost:11434',
      openAiApiKey: '',
    },
  },
};

export function loadConfig(
  overrides: Partial<AgentConfig> = {},
  opts?: { skipApiKey?: boolean },
): AgentConfig {
  let config: AgentConfig = structuredClone(DEFAULTS);

  const configPath = paths.config();
  if (existsSync(configPath)) {
    const file = JSON.parse(readFileSync(configPath, 'utf-8'));
    config = mergeConfig(config, file);
  }

  if (process.env.OPENROUTER_API_KEY) config.apiKey = process.env.OPENROUTER_API_KEY;
  if (process.env.AGENT_MODEL) config.model = process.env.AGENT_MODEL;
  if (process.env.AGENT_MAX_STEPS) config.maxSteps = positiveNumber('AGENT_MAX_STEPS', process.env.AGENT_MAX_STEPS);
  if (process.env.AGENT_MAX_COST) config.maxCost = positiveNumber('AGENT_MAX_COST', process.env.AGENT_MAX_COST);

  const sessionsEnabled = boolEnv(process.env.AGENT_SESSIONS);
  if (sessionsEnabled !== undefined) config.sessionEnabled = sessionsEnabled;
  if (process.env.AGENT_SESSION_DIR) config.sessionDir = process.env.AGENT_SESSION_DIR;
  if (process.env.AGENT_SESSION_RETENTION) {
    // 0 is meaningful here ("keep everything"), so this one allows zero.
    const n = Number(process.env.AGENT_SESSION_RETENTION);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`AGENT_SESSION_RETENTION must be zero or a positive number, got: ${process.env.AGENT_SESSION_RETENTION}`);
    }
    config.sessionRetention = n;
  }

  // ── Memory environment ────────────────────────────────────────────
  const memoryEnabled = boolEnv(process.env.AGENT_MEMORY);
  if (memoryEnabled !== undefined) config.memory.enabled = memoryEnabled;
  if (process.env.MEM0_API_KEY) config.memory.platform.apiKey = process.env.MEM0_API_KEY;
  if (process.env.MEM0_HOST) config.memory.platform.host = process.env.MEM0_HOST;
  if (process.env.MEM0_USER_ID) config.memory.userId = process.env.MEM0_USER_ID;
  if (process.env.MEM0_AGENT_ID) config.memory.agentId = process.env.MEM0_AGENT_ID;
  if (process.env.MEM0_TOP_K) config.memory.topK = positiveNumber('MEM0_TOP_K', process.env.MEM0_TOP_K);
  if (process.env.OPENAI_API_KEY) config.memory.oss.openAiApiKey = process.env.OPENAI_API_KEY;
  if (process.env.QDRANT_URL) config.memory.oss.qdrantUrl = process.env.QDRANT_URL;
  if (process.env.QDRANT_API_KEY) config.memory.oss.qdrantApiKey = process.env.QDRANT_API_KEY;
  if (process.env.OLLAMA_URL) config.memory.oss.ollamaUrl = process.env.OLLAMA_URL;
  if (process.env.MEM0_EMBEDDING_MODEL) config.memory.oss.embeddingModel = process.env.MEM0_EMBEDDING_MODEL;
  if (process.env.MEM0_EMBEDDING_DIMS) {
    config.memory.oss.embeddingDims = positiveNumber('MEM0_EMBEDDING_DIMS', process.env.MEM0_EMBEDDING_DIMS);
  }

  const embedderEnv = process.env.MEM0_EMBEDDER?.toLowerCase();
  if (embedderEnv === 'ollama' || embedderEnv === 'openai') {
    config.memory.oss.embeddingProvider = embedderEnv;
  } else if (embedderEnv) {
    throw new Error(`MEM0_EMBEDDER must be "ollama" or "openai", got: ${JSON.stringify(embedderEnv)}`);
  }

  const backendEnv = process.env.MEM0_BACKEND?.toLowerCase();
  if (backendEnv === 'platform' || backendEnv === 'oss') {
    config.memory.backend = backendEnv;
  } else if (backendEnv) {
    throw new Error(`MEM0_BACKEND must be "platform" or "oss", got: ${JSON.stringify(backendEnv)}`);
  } else if (!config.memory.platform.apiKey && !hasExplicitBackend()) {
    // No Mem0 key anywhere — the self-hosted store is the only one that can work.
    config.memory.backend = 'oss';
  }

  config = mergeConfig(config, overrides);

  // The OSS extractor reuses the agent's OpenRouter credentials.
  if (!config.memory.oss.openRouterApiKey) config.memory.oss.openRouterApiKey = config.apiKey;

  if (!config.sessionDir) config.sessionDir = paths.sessions();

  // Fill the embedder defaults last, once the provider is finally known — so
  // switching provider does not strand you with the other one's dimensions.
  const embedderDefaults = EMBEDDER_DEFAULTS[config.memory.oss.embeddingProvider];
  if (!config.memory.oss.embeddingModel) config.memory.oss.embeddingModel = embedderDefaults.model;
  if (!config.memory.oss.embeddingDims) config.memory.oss.embeddingDims = embedderDefaults.dims;

  if (!config.apiKey && !opts?.skipApiKey) throw new Error('OPENROUTER_API_KEY is required.');
  return config;
}

/** Did agent.config.json pin a backend? Env/CLI still win over it. */
function hasExplicitBackend(): boolean {
  const configPath = paths.config();
  if (!existsSync(configPath)) return false;
  try {
    return Boolean(JSON.parse(readFileSync(configPath, 'utf-8'))?.memory?.backend);
  } catch {
    return false;
  }
}

/** Shallow merge, one level deep into `memory` so partial overrides work. */
function mergeConfig(base: AgentConfig, patch: Partial<AgentConfig>): AgentConfig {
  const { memory, ...rest } = patch;
  const merged: AgentConfig = { ...base, ...rest };
  if (memory) {
    merged.memory = {
      ...base.memory,
      ...memory,
      platform: { ...base.memory.platform, ...memory.platform },
      oss: { ...base.memory.oss, ...memory.oss },
    };
  }
  return merged;
}
