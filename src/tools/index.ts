import { serverTool } from '@openrouter/agent';
import { fileReadTool } from './file-read.js';
import { globTool } from './glob.js';
import { grepTool } from './grep.js';
import { listDirTool } from './list-dir.js';

/**
 * The reviewer's entire tool surface.
 *
 * Read-only by construction, not by flag: there is no write-capable tool to
 * disable, so the guarantee cannot erode through a later conditional. Anything
 * added here must be incapable of changing the repository under review.
 *
 * `as const` unlocks full type inference for tool calls downstream.
 * See: https://openrouter.ai/docs/agent-sdk/call-model/tools
 */
export const tools = [
  fileReadTool,
  globTool,
  grepTool,
  listDirTool,

  // Server tools — executed by OpenRouter, no client implementation needed.
  serverTool({ type: 'openrouter:web_search' }),
  serverTool({ type: 'openrouter:web_fetch' }),
] as const;

/**
 * Names of every tool that can mutate anything. Empty, and asserted to stay
 * empty by the test suite — this is the read-only property expressed as code
 * rather than as a promise in a document.
 */
export const MUTATING_TOOLS: readonly string[] = [];
