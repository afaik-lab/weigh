import { serverTool } from '@openrouter/agent';
import type { PathRecorder } from './root.js';
import { makeFileReadTool } from './file-read.js';
import { makeGlobTool } from './glob.js';
import { makeGrepTool } from './grep.js';
import { makeListDirTool } from './list-dir.js';

/**
 * The reviewer's entire tool surface, bound to one repository.
 *
 * Read-only by construction, not by flag: there is no write-capable tool to
 * disable, so the guarantee cannot erode through a later conditional. Anything
 * added here must be incapable of changing the repository under review.
 *
 * Built per run rather than shared, because `root` is the second half of the
 * guarantee. A tool that resolved paths against the working directory would
 * read the wrong repository whenever nimbus is pointed at a checkout it did not
 * start in — and would happily read outside any repository at all.
 *
 * `as const` unlocks full type inference for tool calls downstream.
 * See: https://openrouter.ai/docs/agent-sdk/call-model/tools
 */
export function createTools(root: string, recorder?: PathRecorder) {
  return [
    makeFileReadTool(root, recorder),
    makeGlobTool(root),
    makeGrepTool(root, recorder),
    makeListDirTool(root),

    // Server tools — executed by OpenRouter, no client implementation needed.
    serverTool({ type: 'openrouter:web_search' }),
    serverTool({ type: 'openrouter:web_fetch' }),
  ] as const;
}

/**
 * Names of every tool that can mutate anything. Empty, and asserted to stay
 * empty by the test suite — this is the read-only property expressed as code
 * rather than as a promise in a document.
 */
export const MUTATING_TOOLS: readonly string[] = [];
