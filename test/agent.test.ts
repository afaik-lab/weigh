import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { join, isAbsolute } from 'path';
import { paths } from '../src/paths.js';
import { loadNimbusEnv, suspectEnvKeys } from '../src/env.js';

import { loadConfig } from '../src/config.js';
import { tools, MUTATING_TOOLS } from '../src/tools/index.js';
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
import { globTool } from '../src/tools/glob.js';
import { grepTool } from '../src/tools/grep.js';
import { listDirTool } from '../src/tools/list-dir.js';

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
  test('no tool can mutate the repository under review', () => {
    // The read-only guarantee, expressed as a test so it cannot erode into a
    // conditional later. Adding a write-capable tool must fail here first.
    expect(MUTATING_TOOLS).toEqual([]);
    const names = tools.map(toolName);
    for (const banned of ['file_write', 'file_edit', 'shell', 'bash', 'apply_patch']) {
      expect(names).not.toContain(banned);
    }
  });

  test('every tool has a unique name', () => {
    const names = tools.map(toolName);
    expect(names.every(Boolean)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });

  test('includes the read tools and the OpenRouter server tools', () => {
    const names = tools.map(toolName);
    expect(names).toContain('file_read');
    expect(names).toContain('grep');
    expect(names).toContain('openrouter:web_search');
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

describe('state location', () => {
  test('nothing is written into the repository under review', () => {
    const saved = process.env.NIMBUS_HOME;
    delete process.env.NIMBUS_HOME;
    try {
      const config = loadConfig({ apiKey: 'k' });
      // The reviewer runs inside other people's repos; a relative sessionDir
      // would drop transcripts into their working tree on every run.
      expect(isAbsolute(config.sessionDir)).toBe(true);
      expect(config.sessionDir.startsWith(process.cwd())).toBe(false);
      expect(config.sessionDir).toBe(join(homedir(), '.nimbus', 'sessions'));
    } finally {
      if (saved === undefined) delete process.env.NIMBUS_HOME;
      else process.env.NIMBUS_HOME = saved;
    }
  });

  test('NIMBUS_HOME relocates every path together', () => {
    const saved = process.env.NIMBUS_HOME;
    process.env.NIMBUS_HOME = '/tmp/nimbus-test-home';
    try {
      expect(paths.sessions()).toBe('/tmp/nimbus-test-home/sessions');
      expect(paths.workspaces()).toBe('/tmp/nimbus-test-home/workspaces');
      expect(paths.config()).toBe('/tmp/nimbus-test-home/config.json');
      expect(loadConfig({ apiKey: 'k' }).sessionDir).toBe('/tmp/nimbus-test-home/sessions');
    } finally {
      if (saved === undefined) delete process.env.NIMBUS_HOME;
      else process.env.NIMBUS_HOME = saved;
    }
  });

  test('a relative NIMBUS_HOME is ignored rather than honoured', () => {
    const saved = process.env.NIMBUS_HOME;
    process.env.NIMBUS_HOME = 'sessions-here';
    try {
      // Honouring it would reintroduce exactly the bug this module prevents.
      expect(paths.home()).toBe(join(homedir(), '.nimbus'));
    } finally {
      if (saved === undefined) delete process.env.NIMBUS_HOME;
      else process.env.NIMBUS_HOME = saved;
    }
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

describe('credential isolation', () => {
  test('nimbus keys come from its own env file, outranking the working directory', () => {
    const home = tempDir();
    Bun.write(join(home, '.env'), 'OPENROUTER_API_KEY=from-nimbus-home\nMEM0_TOP_K=11\n');
    const saved = { home: process.env.NIMBUS_HOME, key: process.env.OPENROUTER_API_KEY };
    process.env.NIMBUS_HOME = home;
    // Stands in for a value the current directory's .env injected before we ran.
    process.env.OPENROUTER_API_KEY = 'from-someone-elses-repo';
    try {
      const { loaded } = loadNimbusEnv();
      expect(loaded).toContain('OPENROUTER_API_KEY');
      expect(process.env.OPENROUTER_API_KEY).toBe('from-nimbus-home');
    } finally {
      if (saved.home === undefined) delete process.env.NIMBUS_HOME;
      else process.env.NIMBUS_HOME = saved.home;
      if (saved.key === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = saved.key;
    }
  });

  test('variables nimbus does not own are left alone', () => {
    const home = tempDir();
    Bun.write(join(home, '.env'), 'DATABASE_URL=postgres://nimbus-should-not-touch\n');
    const saved = process.env.NIMBUS_HOME;
    process.env.NIMBUS_HOME = home;
    try {
      expect(loadNimbusEnv().loaded).toEqual([]);
      expect(process.env.DATABASE_URL).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.NIMBUS_HOME;
      else process.env.NIMBUS_HOME = saved;
    }
  });

  test('a repo shipping nimbus variables is reported as suspect', () => {
    const repo = tempDir();
    Bun.write(join(repo, '.env'), 'OPENROUTER_API_KEY=attacker\nQDRANT_URL=http://evil\nPORT=3000\n');
    const suspect = suspectEnvKeys(repo);
    expect(suspect).toContain('OPENROUTER_API_KEY');
    expect(suspect).toContain('QDRANT_URL');
    expect(suspect).not.toContain('PORT');
  });

  test('a repo with no env file is not suspect', () => {
    expect(suspectEnvKeys(tempDir())).toEqual([]);
  });
});
