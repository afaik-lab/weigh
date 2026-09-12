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
export type { AgentConfig } from './config.js';
export { tools } from './tools/index.js';
export { initSessionDir, loadSession, saveMessage, listSessions, newSessionPath } from './session.js';
