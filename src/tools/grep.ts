import { tool } from '@openrouter/agent/tool';
import { z } from 'zod';
import { readdirSync, statSync } from 'fs';
import { readFile } from 'fs/promises';
import { spawnSync } from 'child_process';
import { join } from 'path';
import { confine, describeArgs, display, type ToolHooks } from './root.js';

const MAX_MATCHES = 100;

type Match = { file: string; line: number; content: string };

function hasRipgrep(): boolean {
  return spawnSync('which', ['rg']).status === 0;
}

function ripgrep(root: string, pattern: string, target: string, glob: string | undefined, ignoreCase: boolean): Match[] {
  const args = ['rg', '--line-number', '--no-heading', '--color', 'never', '--max-count', String(MAX_MATCHES)];
  if (ignoreCase) args.push('--ignore-case');
  if (glob) args.push('--glob', glob);
  args.push('--regexp', pattern, target);

  const proc = spawnSync(args[0]!, args.slice(1), { maxBuffer: 32 * 1024 * 1024 });
  // rg exits 1 when there are no matches — that is not an error.
  if (proc.status !== 0 && proc.status !== 1) {
    throw new Error(proc.stderr?.toString().trim() || `rg exited ${proc.status}`);
  }
  return proc.stdout
    .toString()
    .split('\n')
    .filter(Boolean)
    .slice(0, MAX_MATCHES)
    .map((line) => {
      const m = line.match(/^(.*?):(\d+):(.*)$/);
      if (!m) return null;
      // rg echoes the path it was given; the model asked about a repository, so
      // answer in the repository's terms rather than in absolute paths.
      return { file: display(root, m[1]!), line: Number(m[2]), content: m[3]!.slice(0, 500) };
    })
    .filter((m): m is Match => m !== null);
}

function walk(dir: string, out: string[], globRe: RegExp | null): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= 5000) return;
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out, globRe);
    else if (!globRe || globRe.test(entry.name)) out.push(full);
  }
}

async function fallbackGrep(
  root: string,
  pattern: string,
  target: string,
  glob: string | undefined,
  ignoreCase: boolean,
): Promise<Match[]> {
  const re = new RegExp(pattern, ignoreCase ? 'i' : undefined);
  // Translate a simple "*.ts"-style filter into a filename regex.
  const globRe = glob
    ? new RegExp('^' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
    : null;

  const files: string[] = [];
  if (statSync(target).isDirectory()) walk(target, files, globRe);
  else files.push(target);

  const matches: Match[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = await readFile(file, 'utf-8');
    } catch {
      continue; // binary or unreadable
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i]!)) {
        matches.push({ file: display(root, file), line: i + 1, content: lines[i]!.slice(0, 500) });
        if (matches.length >= MAX_MATCHES) return matches;
      }
    }
  }
  return matches;
}

export const makeGrepTool = (root: string, hooks?: ToolHooks) =>
  tool({
    name: 'grep',
    description:
      'Search file contents by regular expression within the repository under review. Uses ripgrep when available and falls back to a built-in walker. Returns up to 100 matches as {file, line, content}, with paths relative to the repository root.',
    inputSchema: z.object({
      pattern: z.string().describe('Regex pattern to search for'),
      path: z.string().optional().describe('Directory or file to search, relative to the repository root'),
      glob: z.string().optional().describe('File filter, e.g. "*.ts"'),
      ignoreCase: z.boolean().optional().describe('Case-insensitive search'),
    }),
    execute: async ({ pattern, path, glob, ignoreCase = false }) => {
      hooks?.onCall?.('grep', describeArgs({ pattern, path }));
      const confined = confine(root, path);
      if (!confined.ok) return { error: confined.error };
      const target = confined.path;
      try {
        const matches = hasRipgrep()
          ? ripgrep(root, pattern, target, glob, ignoreCase)
          : await fallbackGrep(root, pattern, target, glob, ignoreCase);
        if (path) hooks?.recorder?.record(path);
        return {
          matches,
          count: matches.length,
          ...(matches.length >= MAX_MATCHES && {
            truncated: true,
            hint: `Capped at ${MAX_MATCHES} matches. Narrow the pattern or scope the search with path/glob.`,
          }),
        };
      } catch (err: any) {
        if (err.code === 'ENOENT') return { error: `Path not found: ${path ?? '.'}` };
        return { error: err.message };
      }
    },
  });
