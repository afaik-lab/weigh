import { tool } from '@openrouter/agent/tool';
import { z } from 'zod';
import { readdirSync } from 'fs';
import { confine, describeArgs, display, type ToolHooks } from './root.js';

const MAX_ENTRIES = 500;

// No recorder, for the same reason as glob: names are not contents.
export const makeListDirTool = (root: string, hooks?: ToolHooks) =>
  tool({
    name: 'list_dir',
    description:
      'List the contents of a directory in the repository under review. Directories are suffixed with "/". Results are sorted and capped at 500 entries.',
    inputSchema: z.object({
      path: z.string().optional().describe('Directory, relative to the repository root (default: the root)'),
    }),
    execute: async ({ path }) => {
      hooks?.onCall?.('list_dir', describeArgs({ path }));
      const target = confine(root, path);
      if (!target.ok) return { error: target.error };
      const dir = target.path;
      try {
        const entries = readdirSync(dir, { withFileTypes: true })
          .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
          .sort((a, b) => a.localeCompare(b));
        const truncated = entries.length > MAX_ENTRIES;
        return {
          path: display(root, dir),
          entries: entries.slice(0, MAX_ENTRIES),
          count: entries.length,
          ...(truncated && { truncated: true }),
        };
      } catch (err: any) {
        const asked = path ?? '.';
        if (err.code === 'ENOENT') return { error: `Directory not found: ${asked}` };
        if (err.code === 'ENOTDIR') return { error: `Not a directory: ${asked}` };
        if (err.code === 'EACCES') return { error: `Permission denied: ${asked}` };
        return { error: err.message };
      }
    },
  });
