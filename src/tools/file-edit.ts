import { tool } from '@openrouter/agent/tool';
import { z } from 'zod';

/** Minimal unified diff between two texts, with 3 lines of context. */
function unifiedDiff(path: string, before: string, after: string): string {
  const a = before.split('\n');
  const b = after.split('\n');

  // Trim the common prefix/suffix so the hunk covers only what changed.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const ctx = 3;
  const from = Math.max(0, start - ctx);
  const toA = Math.min(a.length - 1, endA + ctx);
  const toB = Math.min(b.length - 1, endB + ctx);

  const lines: string[] = [`--- ${path}`, `+++ ${path}`];
  lines.push(`@@ -${from + 1},${toA - from + 1} +${from + 1},${toB - from + 1} @@`);
  for (let i = from; i < start; i++) lines.push(` ${a[i]}`);
  for (let i = start; i <= endA; i++) lines.push(`-${a[i]}`);
  for (let i = start; i <= endB; i++) lines.push(`+${b[i]}`);
  for (let i = endA + 1; i <= toA; i++) lines.push(` ${a[i]}`);
  return lines.join('\n');
}

export const fileEditTool = tool({
  name: 'file_edit',
  description:
    'Apply one or more exact search-and-replace edits to an existing file and return a unified diff. Each old_text must appear exactly once in the file — include surrounding context to disambiguate. Edits are applied in order and the file is only written if every edit matches.',
  inputSchema: z.object({
    path: z.string().describe('Absolute path to the file'),
    edits: z
      .array(
        z.object({
          old_text: z.string().describe('Exact text to find (must be unique in the file)'),
          new_text: z.string().describe('Replacement text'),
        }),
      )
      .min(1)
      .describe('Edits to apply, in order'),
  }),
  execute: async ({ path, edits }) => {
    try {
      const original = await Bun.file(path).text();
      let result = original;

      for (const [i, edit] of edits.entries()) {
        if (edit.old_text === edit.new_text) {
          return { error: `Edit ${i + 1}: old_text and new_text are identical` };
        }
        const first = result.indexOf(edit.old_text);
        if (first === -1) {
          return { error: `Edit ${i + 1}: old_text not found in ${path}` };
        }
        if (result.indexOf(edit.old_text, first + 1) !== -1) {
          return {
            error: `Edit ${i + 1}: old_text appears multiple times in ${path}. Add surrounding context to make it unique.`,
          };
        }
        result = result.slice(0, first) + edit.new_text + result.slice(first + edit.old_text.length);
      }

      await Bun.write(path, result);
      return { path, edits: edits.length, diff: unifiedDiff(path, original, result) };
    } catch (err: any) {
      if (err.code === 'ENOENT') return { error: `File not found: ${path}` };
      if (err.code === 'EACCES') return { error: `Permission denied: ${path}` };
      return { error: err.message };
    }
  },
});
