import { tool } from '@openrouter/agent/tool';
import { z } from 'zod';
import { readdirSync } from 'fs';

const MAX_ENTRIES = 500;

export const listDirTool = tool({
  name: 'list_dir',
  description:
    'List the contents of a directory. Directories are suffixed with "/". Results are sorted and capped at 500 entries.',
  inputSchema: z.object({
    path: z.string().optional().describe('Directory to list (default: cwd)'),
  }),
  execute: async ({ path }) => {
    const dir = path ?? process.cwd();
    try {
      const entries = readdirSync(dir, { withFileTypes: true })
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        .sort((a, b) => a.localeCompare(b));
      const truncated = entries.length > MAX_ENTRIES;
      return {
        path: dir,
        entries: entries.slice(0, MAX_ENTRIES),
        count: entries.length,
        ...(truncated && { truncated: true }),
      };
    } catch (err: any) {
      if (err.code === 'ENOENT') return { error: `Directory not found: ${dir}` };
      if (err.code === 'ENOTDIR') return { error: `Not a directory: ${dir}` };
      if (err.code === 'EACCES') return { error: `Permission denied: ${dir}` };
      return { error: err.message };
    }
  },
});
