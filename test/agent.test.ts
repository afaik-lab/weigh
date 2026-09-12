import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { loadConfig } from '../src/config.js';
import { tools } from '../src/tools/index.js';
import {
  initSessionDir,
  saveMessage,
  loadSession,
  newSessionPath,
  listSessions,
  pruneSessions,
  summarizeSessions,
} from '../src/session.js';
import { fileReadTool } from '../src/tools/file-read.js';
import { fileWriteTool } from '../src/tools/file-write.js';
import { fileEditTool } from '../src/tools/file-edit.js';
import { globTool } from '../src/tools/glob.js';
import { grepTool } from '../src/tools/grep.js';
import { listDirTool } from '../src/tools/list-dir.js';
import { shellTool } from '../src/tools/shell.js';

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nimbus-test-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

// tool() wraps the definition as { type: 'function', function: { name, execute, ... } },
// and serverTool() as { _brand: 'server-tool', config: { type } }. These helpers
// reach through both shapes so the tests read cleanly.
const run = (tool: any, args: any) => tool.function.execute(args);
const toolName = (tool: any): string => tool.function?.name ?? tool.config?.type;

describe('config', () => {
  test('applies defaults and overrides', () => {
    const config = loadConfig({ apiKey: 'test-key', maxSteps: 5 });
    expect(config.apiKey).toBe('test-key');
    expect(config.maxSteps).toBe(5);
    expect(config.model).toContain('/');
    expect(config.systemPrompt).toContain('{cwd}');
  });

  test('requires an API key unless skipped', () => {
    const previous = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    try {
      expect(() => loadConfig()).toThrow('OPENROUTER_API_KEY is required.');
      expect(loadConfig({}, { skipApiKey: true }).apiKey).toBe('');
    } finally {
      if (previous) process.env.OPENROUTER_API_KEY = previous;
    }
  });

  test('rejects a non-numeric AGENT_MAX_STEPS', () => {
    process.env.AGENT_MAX_STEPS = 'lots';
    try {
      expect(() => loadConfig({ apiKey: 'k' })).toThrow('AGENT_MAX_STEPS must be a positive number');
    } finally {
      delete process.env.AGENT_MAX_STEPS;
    }
  });
});

describe('tools registry', () => {
  test('every tool has a unique name', () => {
    const names = tools.map(toolName);
    expect(names.every(Boolean)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });

  test('includes the file tools and the OpenRouter server tools', () => {
    const names = tools.map(toolName);
    expect(names).toContain('file_read');
    expect(names).toContain('shell');
    expect(names).toContain('openrouter:web_search');
  });
});

describe('file tools', () => {
  test('write then read round-trips', async () => {
    const path = join(tempDir(), 'nested', 'hello.txt');
    const written: any = await run(fileWriteTool, { path, content: 'hello\nworld' });
    expect(written.written).toBe(true);

    const read: any = await run(fileReadTool, { path });
    expect(read.content).toBe('hello\nworld');
    expect(read.totalLines).toBe(2);
    expect(read.truncated).toBeUndefined();
  });

  test('read paginates with offset and limit', async () => {
    const path = join(tempDir(), 'many.txt');
    await Bun.write(path, Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n'));

    const read: any = await run(fileReadTool, { path, offset: 3, limit: 2 });
    expect(read.content).toBe('line 3\nline 4');
    expect(read.truncated).toBe(true);
    expect(read.nextOffset).toBe(5);
  });

  test('read reports a missing file as an error, not a throw', async () => {
    const read: any = await run(fileReadTool, { path: join(tempDir(), 'nope.txt') });
    expect(read.error).toContain('File not found');
  });

  test('edit applies a replacement and returns a diff', async () => {
    const path = join(tempDir(), 'edit.txt');
    await Bun.write(path, 'one\ntwo\nthree');

    const edited: any = await run(fileEditTool, { path, edits: [{ old_text: 'two', new_text: 'TWO' }] });
    expect(edited.edits).toBe(1);
    expect(edited.diff).toContain('-two');
    expect(edited.diff).toContain('+TWO');
    expect(readFileSync(path, 'utf-8')).toBe('one\nTWO\nthree');
  });

  test('edit refuses an ambiguous match and leaves the file untouched', async () => {
    const path = join(tempDir(), 'dup.txt');
    await Bun.write(path, 'dup\ndup');

    const edited: any = await run(fileEditTool, { path, edits: [{ old_text: 'dup', new_text: 'x' }] });
    expect(edited.error).toContain('multiple times');
    expect(readFileSync(path, 'utf-8')).toBe('dup\ndup');
  });
});

describe('search tools', () => {
  test('glob finds files by pattern', async () => {
    const dir = tempDir();
    await Bun.write(join(dir, 'src', 'a.ts'), 'export const a = 1;');
    await Bun.write(join(dir, 'src', 'b.txt'), 'not typescript');

    const found: any = await run(globTool, { pattern: '**/*.ts', path: dir });
    expect(found.files).toEqual(['src/a.ts']);
  });

  test('grep finds a match with its line number', async () => {
    const dir = tempDir();
    await Bun.write(join(dir, 'code.ts'), 'const x = 1;\n// TODO: fix this\n');

    const found: any = await run(grepTool, { pattern: 'TODO', path: dir });
    expect(found.count).toBe(1);
    expect(found.matches[0].line).toBe(2);
  });

  test('list_dir marks directories with a trailing slash', async () => {
    const dir = tempDir();
    await Bun.write(join(dir, 'sub', 'file.txt'), 'x');

    const listed: any = await run(listDirTool, { path: dir });
    expect(listed.entries).toContain('sub/');
  });
});

describe('shell tool', () => {
  test('captures stdout and the exit code', async () => {
    const result: any = await run(shellTool, { command: 'echo nimbus' });
    expect(result.output).toBe('nimbus');
    expect(result.exitCode).toBe(0);
  });

  test('reports a non-zero exit code', async () => {
    const result: any = await run(shellTool, { command: 'exit 3' });
    expect(result.exitCode).toBe(3);
  });

  test('kills a command that exceeds its timeout', async () => {
    const result: any = await run(shellTool, { command: 'sleep 5', timeout: 0.2 });
    expect(result.timedOut).toBe(true);
  });
});

describe('session persistence', () => {
  test('appended messages replay in order', async () => {
    const dir = join(tempDir(), '.sessions');
    initSessionDir(dir);
    const path = newSessionPath(dir);

    saveMessage(path, { role: 'user', content: 'hi' });
    saveMessage(path, { role: 'assistant', content: 'hello' });

    const messages = await loadSession(path);
    expect(messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]);
    expect(listSessions(dir)).toHaveLength(1);
  });

  test('loading a missing session returns an empty history', async () => {
    expect(await loadSession(join(tempDir(), 'missing.jsonl'))).toEqual([]);
  });
});

describe('session retention', () => {
  test('AGENT_SESSIONS=0 disables sessions; AGENT_SESSION_DIR relocates them', () => {
    const saved = { on: process.env.AGENT_SESSIONS, dir: process.env.AGENT_SESSION_DIR };
    process.env.AGENT_SESSIONS = '0';
    process.env.AGENT_SESSION_DIR = '/tmp/nimbus-sessions';
    try {
      const config = loadConfig({ apiKey: 'k' });
      expect(config.sessionEnabled).toBe(false);
      expect(config.sessionDir).toBe('/tmp/nimbus-sessions');
    } finally {
      if (saved.on === undefined) delete process.env.AGENT_SESSIONS;
      else process.env.AGENT_SESSIONS = saved.on;
      if (saved.dir === undefined) delete process.env.AGENT_SESSION_DIR;
      else process.env.AGENT_SESSION_DIR = saved.dir;
    }
  });

  test('retention defaults to unlimited and rejects a negative value', () => {
    expect(loadConfig({ apiKey: 'k' }).sessionRetention).toBe(0);
    process.env.AGENT_SESSION_RETENTION = '-2';
    try {
      expect(() => loadConfig({ apiKey: 'k' })).toThrow('AGENT_SESSION_RETENTION');
    } finally {
      delete process.env.AGENT_SESSION_RETENTION;
    }
  });

  test('prune keeps the newest n and deletes the rest', async () => {
    const dir = tempDir();
    initSessionDir(dir);
    // ISO-timestamp names sort chronologically, so these are oldest → newest.
    for (const id of ['2026-01-01T00-00-00-000Z', '2026-01-02T00-00-00-000Z', '2026-01-03T00-00-00-000Z']) {
      saveMessage(join(dir, `${id}.jsonl`), { role: 'user', content: id });
    }

    const removed = pruneSessions(dir, 2);
    expect(removed).toEqual(['2026-01-01T00-00-00-000Z']);
    expect(listSessions(dir)).toHaveLength(2);
  });

  test('a non-positive keep means unlimited and removes nothing', async () => {
    const dir = tempDir();
    initSessionDir(dir);
    saveMessage(join(dir, '2026-01-01T00-00-00-000Z.jsonl'), { role: 'user', content: 'x' });

    // Guards against a misread config wiping the directory.
    expect(pruneSessions(dir, 0)).toEqual([]);
    expect(pruneSessions(dir, -5)).toEqual([]);
    expect(listSessions(dir)).toHaveLength(1);
  });

  test('summarize returns newest first with a preview of the opening message', async () => {
    const dir = tempDir();
    initSessionDir(dir);
    saveMessage(join(dir, '2026-01-01T00-00-00-000Z.jsonl'), { role: 'user', content: 'the older question' });
    saveMessage(join(dir, '2026-01-02T00-00-00-000Z.jsonl'), { role: 'user', content: 'the newer question' });

    const summaries = await summarizeSessions(dir);
    expect(summaries.map((s) => s.preview)).toEqual(['the newer question', 'the older question']);
    expect(summaries[0]!.id).toBe('2026-01-02T00-00-00-000Z');
  });
});
