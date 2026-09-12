import { tool } from '@openrouter/agent/tool';
import { z } from 'zod';

const DEFAULT_TIMEOUT_S = 120;
const MAX_OUTPUT_LINES = 2000;
const MAX_OUTPUT_BYTES = 256 * 1024;

function capOutput(output: string): { output: string; truncated: boolean } {
  let truncated = false;
  let text = output;

  const lines = text.split('\n');
  if (lines.length > MAX_OUTPUT_LINES) {
    text = lines.slice(-MAX_OUTPUT_LINES).join('\n');
    truncated = true;
  }
  if (Buffer.byteLength(text) > MAX_OUTPUT_BYTES) {
    text = text.slice(-MAX_OUTPUT_BYTES);
    truncated = true;
  }
  return { output: text, truncated };
}

export const shellTool = tool({
  name: 'shell',
  description:
    'Execute a shell command and return its combined stdout/stderr plus exit code. Output is capped at the last 2000 lines / 256KB. Commands are killed when the timeout elapses.',
  inputSchema: z.object({
    command: z.string().describe('Shell command to execute'),
    timeout: z.number().optional().describe(`Timeout in seconds (default: ${DEFAULT_TIMEOUT_S})`),
    cwd: z.string().optional().describe('Working directory (default: cwd)'),
  }),
  execute: async ({ command, timeout, cwd }) => {
    const shell = process.env.SHELL ?? '/bin/bash';
    const timeoutMs = (timeout ?? DEFAULT_TIMEOUT_S) * 1000;

    try {
      const proc = Bun.spawn([shell, '-c', command], {
        cwd: cwd ?? process.cwd(),
        stdout: 'pipe',
        stderr: 'pipe',
      });

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        proc.kill();
      }, timeoutMs);

      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      clearTimeout(timer);

      const combined = [stdout, stderr].filter(Boolean).join('').trimEnd();
      const { output, truncated } = capOutput(combined);

      return {
        output,
        exitCode,
        ...(truncated && { truncated: true, hint: 'Showing the tail of the output.' }),
        ...(timedOut ? { timedOut: true, hint: `Command killed after ${timeout ?? DEFAULT_TIMEOUT_S}s.` } : {}),
      };
    } catch (err: any) {
      return { error: err.message };
    }
  },
});
