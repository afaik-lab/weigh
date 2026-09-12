import { tool } from '@openrouter/agent/tool';
import { z } from 'zod';

/**
 * Template for a domain-specific tool. Rename the export, the `name`, and the
 * schema, then register it in src/tools/index.ts.
 *
 * The `description` is the entire contract the model sees — say what the tool
 * does, when to reach for it, and what it returns. Returning `{ error }` on
 * failure lets the model recover instead of aborting the run.
 */
export const myCustomTool = tool({
  name: 'my_tool',
  description: 'Describe what this tool does and when the model should use it.',
  inputSchema: z.object({
    param: z.string().describe('Description of the parameter'),
  }),
  // Optional: require approval before execution (see the tool-approval module).
  // requireApproval: true,
  execute: async ({ param }) => {
    try {
      return { result: param };
    } catch (err: any) {
      return { error: err.message };
    }
  },
});
