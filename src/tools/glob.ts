import { tool } from '@openrouter/agent/tool';
import { glob as fsGlob } from 'fs/promises';
import { z } from 'zod';
import { confine, describeArgs, type ToolHooks } from './root.js';

const MAX_RESULTS = 1000;

// No recorder: listing names is not reading content, so a glob can never
// establish that a changed file was actually looked at.
export const makeGlobTool = (root: string, hooks?: ToolHooks) =>
  tool({
    name: 'glob',
    description:
      'Find files by glob pattern, e.g. "src/**/*.ts", within the repository under review. Returns paths relative to the search directory. node_modules and .git are excluded; results are capped at 1000.',
    inputSchema: z.object({
      pattern: z.string().describe('Glob pattern, e.g. "src/**/*.ts"'),
      path: z.string().optional().describe('Directory to search in, relative to the repository root'),
    }),
    execute: async ({ pattern, path }) => {
      hooks?.onCall?.('glob', describeArgs({ pattern, path }));
      const target = confine(root, path);
      if (!target.ok) return { error: target.error };
      try {
        const cwd = target.path;
        const files: string[] = [];
        let truncated = false;

        // Dotfiles are skipped by default, matching the documented behaviour.
        for await (const file of fsGlob(pattern, { cwd })) {
          if (file.includes('node_modules') || file.includes('.git/')) continue;
          files.push(file);
          if (files.length >= MAX_RESULTS) {
            truncated = true;
            break;
          }
        }

        files.sort();
        return {
          files,
          count: files.length,
          ...(truncated && { truncated: true, hint: `Capped at ${MAX_RESULTS} results. Narrow the pattern.` }),
        };
      } catch (err: any) {
        return { error: err.message };
      }
    },
  });
