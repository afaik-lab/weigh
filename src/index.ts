/**
 * Library entry point.
 *
 *   import { loadConfig, runAgent } from 'nimbus';
 *
 *   const config = loadConfig({ maxSteps: 10 });
 *   const { text } = await runAgent(config, 'What is in this repo?');
 */
export { runAgent, runAgentWithRetry } from './agent.js';
export type { AgentEvent, ChatMessage } from './agent.js';
export { loadConfig } from './config.js';
export { paths, nimbusHome, ensureDir } from './paths.js';
export { loadNimbusEnv, suspectEnvKeys } from './env.js';
export type { AgentConfig } from './config.js';
export type { RunOptions } from './agent.js';
export { tools, MUTATING_TOOLS } from './tools/index.js';
export {
  initSessionDir,
  loadSession,
  saveMessage,
  listSessions,
  newSessionPath,
  sessionId,
  summarizeSessions,
  pruneSessions,
} from './session.js';
export type { SessionSummary } from './session.js';

// Memory
export {
  createMemoryStore,
  resolveScope,
  recall,
  capture,
  formatMemories,
  NullMemoryStore,
  PlatformMemoryStore,
  OssMemoryStore,
} from './memory/index.js';
export type {
  MemoryStore,
  MemoryScope,
  MemoryRecord,
  MemoryMessage,
  MemoryBackend,
  AddOptions,
  SearchOptions,
  ListOptions,
} from './memory/index.js';
export type { MemorySettings, MemoryBackendName } from './config.js';
