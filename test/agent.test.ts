import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync, symlinkSync } from 'fs';
import { glob as fsGlob } from 'fs/promises';
import { spawnSync } from 'child_process';
import { tmpdir, homedir } from 'os';
import { join, isAbsolute } from 'path';
import { paths } from '../src/paths.js';

import { loadConfig, loadConfigDetailed, loadNimbusEnv } from '../src/config.js';
import { SETTINGS_BY_KEY } from '../src/settings.js';
import { createTools, MUTATING_TOOLS } from '../src/tools/index.js';
import { describeArgs } from '../src/tools/root.js';
import {
  initSessionDir,
  saveMessage,
  loadSession,
  newSessionPath,
  listSessions,
  pruneSessions,
  summarizeSessions,
} from '../src/session.js';
import { makeFileReadTool } from '../src/tools/file-read.js';
import { makeGlobTool } from '../src/tools/glob.js';
import { makeGrepTool } from '../src/tools/grep.js';
import { makeListDirTool } from '../src/tools/list-dir.js';
import { confine } from '../src/tools/root.js';
import { resolveTarget } from '../src/target.js';

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nimbus-test-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

/**
 * Runs `fn` against an empty NIMBUS_HOME.
 *
 * loadConfig reads ~/.nimbus/.env, so without this a developer who has stored
 * credentials gets different results from one who has not — the suite passed on
 * a clean machine and failed the moment that file appeared.
 */
function withCleanHome<T>(fn: (home: string) => T): T {
  const previous = process.env.NIMBUS_HOME;
  process.env.NIMBUS_HOME = tempDir();
  try {
    return fn(process.env.NIMBUS_HOME!);
  } finally {
    restore('NIMBUS_HOME', previous);
  }
}

/** Indirection: a direct read after `delete process.env[k]` narrows to undefined. */
const readEnv = (key: string): string | undefined => process.env[key];

function restore(key: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
}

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
    expect(config.systemPrompt).toContain('{repoRoot}');
  });

  test('requires an API key unless skipped', () => {
    withCleanHome(() => {
      const previous = process.env.OPENROUTER_API_KEY;
      delete process.env.OPENROUTER_API_KEY;
      try {
        expect(() => loadConfig()).toThrow('OPENROUTER_API_KEY is required.');
        expect(loadConfig({}, { skipApiKey: true }).apiKey).toBe('');
      } finally {
        restore('OPENROUTER_API_KEY', previous);
      }
    });
  });

  test('rejects a non-numeric NIMBUS_MAX_STEPS', () => {
    process.env.NIMBUS_MAX_STEPS = 'lots';
    try {
      expect(() => loadConfig({ apiKey: 'k' })).toThrow('NIMBUS_MAX_STEPS must be a number');
    } finally {
      delete process.env.NIMBUS_MAX_STEPS;
    }
  });

  test('every field in the config has a schema entry', () => {
    // Completeness is the invariant the registry exists to hold: an unregistered
    // field cannot be set from a file, validated, or shown by `nimbus config`.
    const flatten = (obj: any, prefix = '', out: string[] = []): string[] => {
      for (const [k, v] of Object.entries(obj ?? {})) {
        const key = prefix ? `${prefix}.${k}` : k;
        if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
        else out.push(key);
      }
      return out;
    };
    const config = loadConfig({ apiKey: 'k' });
    const unregistered = flatten(config).filter((key) => !SETTINGS_BY_KEY.has(key));
    expect(unregistered).toEqual([]);

    // And the reverse: a setting declared but never materialised cannot be read,
    // validated, or shown. Both directions, or the two halves drift again.
    const configKeys = new Set(flatten(config));
    const orphaned = [...SETTINGS_BY_KEY.values()]
      .filter((s) => !s.key.startsWith('$') && !s.optional && !configKeys.has(s.key))
      .map((s) => s.key);
    expect(orphaned).toEqual([]);
  });

  test('an unknown setting warns rather than vanishing', () => {
    // A silently ignored "sessionRetension" is indistinguishable from a setting
    // that does not work, which is the whole failure mode this guards.
    const { warnings } = loadConfigDetailed({ sessionRetension: 5 } as any, { skipApiKey: true });
    expect(warnings.join(' ')).toContain('unknown setting "sessionRetension"');
  });
});

describe('tools registry', () => {
  const tools = createTools(process.cwd());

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

    const found: any = await run(makeGlobTool(dir), { pattern: '**/*.ts' });
    expect(found.files).toEqual(['src/a.ts']);
  });

  test('grep finds a match with its line number', async () => {
    const dir = tempDir();
    await Bun.write(join(dir, 'code.ts'), 'const x = 1;\n// TODO: fix this\n');

    const found: any = await run(makeGrepTool(dir), { pattern: 'TODO' });
    expect(found.count).toBe(1);
    expect(found.matches[0].line).toBe(2);
    // Paths come back in the repository's terms, never as absolute paths.
    expect(found.matches[0].file).toBe('code.ts');
  });

  test('grep without ripgrep reports the same repo-relative paths', async () => {
    // Most CI runners have no ripgrep, so the fallback walker is the branch
    // that actually runs for many users. Emptying PATH makes `which` itself
    // unfindable, which is how hasRipgrep() decides.
    const dir = tempDir();
    writeFileSync(join(dir, 'code.ts'), 'const x = 1;\n// TODO: fix this\n');

    const previous = process.env.PATH;
    process.env.PATH = '';
    try {
      const found: any = await run(makeGrepTool(dir), { pattern: 'TODO' });
      expect(found.count).toBe(1);
      expect(found.matches[0].file).toBe('code.ts');
      expect(found.matches[0].line).toBe(2);
    } finally {
      restore('PATH', previous);
    }
  });

  test('list_dir marks directories with a trailing slash', async () => {
    const dir = tempDir();
    await Bun.write(join(dir, 'sub', 'file.txt'), 'x');

    const listed: any = await run(makeListDirTool(dir), {});
    expect(listed.entries).toContain('sub/');
    expect(listed.path).toBe('.');
  });
});


describe('path confinement', () => {
  // A reviewer reads whatever the model asks it to read, and the model is
  // acting on the contents of someone else's branch. These are the shapes that
  // branch can use to reach outside the checkout.
  function fixture(): { root: string; outside: string } {
    const root = tempDir();
    const outside = tempDir();
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;');
    writeFileSync(join(outside, 'id_rsa'), 'PRIVATE KEY');
    return { root, outside };
  }

  test('a path inside the repository resolves', () => {
    const { root } = fixture();
    const r = confine(root, 'src/a.ts');
    expect(r.ok).toBe(true);
  });

  test('traversal and absolute paths are refused', () => {
    const { root } = fixture();
    for (const path of ['../../etc/passwd', '/etc/passwd', '..']) {
      const r = confine(root, path);
      expect(r.ok).toBe(false);
    }
  });

  test('a symlink committed into the branch cannot smuggle a path out', () => {
    const { root, outside } = fixture();
    symlinkSync(outside, join(root, 'escape'));
    // A lexical check passes this: "<root>/escape/id_rsa" reads as inside.
    const r = confine(root, 'escape/id_rsa');
    expect(r.ok).toBe(false);
  });

  test('a read that fails does not count as coverage', async () => {
    const { root } = fixture();
    const opened: string[] = [];
    const recorder = { record: (p: string) => opened.push(p) };

    // A deleted file is in the changed set by construction, and confine()
    // proves only that a path stays inside the repo — not that anything is
    // there. Crediting it on resolution alone would report a file as read
    // when nothing was ever seen.
    const read = makeFileReadTool(root, { recorder });
    expect((await run(read, { path: 'src/deleted.ts' })).error).toContain('File not found');
    expect(opened).toEqual([]);

    expect((await run(read, { path: 'src/a.ts' })).content).toBe('export const a = 1;');
    expect(opened).toEqual(['src/a.ts']);
  });

  test('a grep that fails does not count as coverage', async () => {
    const { root } = fixture();
    const opened: string[] = [];
    const grep = makeGrepTool(root, { recorder: { record: (p: string) => opened.push(p) } });

    expect((await run(grep, { pattern: 'x', path: 'no-such.ts' })).error).toContain('Path not found: no-such.ts');
    expect(opened).toEqual([]);

    await run(grep, { pattern: 'const', path: 'src/a.ts' });
    expect(opened).toEqual(['src/a.ts']);
  });

  test('listing names is not reading content, so it claims no coverage', async () => {
    // glob and list_dir never see a file's contents. Crediting coverage from
    // them would report a changed file as looked at on the strength of its
    // name appearing in a directory listing.
    const { root } = fixture();
    const opened: string[] = [];
    // Both take the same hooks as the reading tools, so the guarantee is that
    // they never reach for the recorder — not that they cannot be handed one.
    const hooks = { recorder: { record: (p: string) => opened.push(p) } };

    const listed: any = await run(makeListDirTool(root, hooks), { path: 'src' });
    expect(listed.entries).toContain('a.ts');

    const globbed: any = await run(makeGlobTool(root, hooks), { pattern: '**/*.ts' });
    expect(globbed.files).toContain('src/a.ts');

    expect(opened).toEqual([]);
  });

  test('every tool says what it is doing as it starts', async () => {
    // Progress is reported from inside the tools, not read off the SDK's item
    // stream: consuming that stream alongside getText() hangs the run on some
    // provider paths. A listing tool reports itself even though it records no
    // coverage — the two hooks answer different questions.
    const { root } = fixture();
    const calls: Array<[string, string | undefined]> = [];
    const hooks = { onCall: (name: string, detail?: string) => calls.push([name, detail]) };

    await run(makeFileReadTool(root, hooks), { path: 'src/a.ts' });
    await run(makeGrepTool(root, hooks), { pattern: 'const', path: 'src' });
    await run(makeGlobTool(root, hooks), { pattern: '**/*.ts' });
    await run(makeListDirTool(root, hooks), { path: 'src' });

    expect(calls).toEqual([
      ['file_read', 'src/a.ts'],
      ['grep', 'const  in src'],
      ['glob', '**/*.ts'],
      ['list_dir', 'src'],
    ]);
  });

  test('a call that fails still reported itself', async () => {
    // The point of progress is to show what the run is doing, and a read that
    // errors is something it did. Only coverage waits for success.
    const { root } = fixture();
    const calls: string[] = [];
    const hooks = { onCall: (name: string) => calls.push(name) };

    await run(makeFileReadTool(root, hooks), { path: 'src/deleted.ts' });
    expect(calls).toEqual(['file_read']);
  });

  test('a failed read names the path that was asked for', async () => {
    // display() resolves the longest *existing* prefix, so a missing file came
    // back as "File not found: src" — true of the directory, useless to a model
    // trying to work out which path it got wrong.
    const { root } = fixture();
    const read = makeFileReadTool(root);
    expect((await run(read, { path: 'src/deleted.ts' })).error).toBe('File not found: src/deleted.ts');
  });

  test('the tools refuse it too, not just the helper', async () => {
    const { root, outside } = fixture();
    symlinkSync(outside, join(root, 'escape'));
    const read: any = await run(makeFileReadTool(root), { path: 'escape/id_rsa' });
    expect(read.error).toContain('outside the repository');
    expect(read.content).toBeUndefined();
  });

  test('relative paths resolve against the repository, not the process', async () => {
    const { root } = fixture();
    // process.cwd() is the nimbus checkout, where src/a.ts holds different code.
    const read: any = await run(makeFileReadTool(root), { path: 'src/a.ts' });
    expect(read.content).toBe('export const a = 1;');
  });
});

describe('target resolution', () => {
  test('resolves the repository containing the working directory', () => {
    const target = resolveTarget();
    expect(target.root).toBe(process.cwd());
    expect(target.isWorktree).toBe(false);
    expect(target.head).toMatch(/^[0-9a-f]{40}$/);
  });

  test('a subdirectory resolves to the repository root', () => {
    const target = resolveTarget({ repo: join(process.cwd(), 'src') });
    expect(target.root).toBe(process.cwd());
  });

  test('a directory that is not a repository is rejected by name', () => {
    expect(() => resolveTarget({ repo: tempDir() })).toThrow('Not a git repository');
  });

  test('a missing directory is rejected before git is consulted', () => {
    expect(() => resolveTarget({ repo: '/nonexistent-nimbus-target' })).toThrow('No such directory');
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
      // Worktrees and clones are cache: separable, disposable, safe to delete.
      expect(paths.workspaces()).toBe('/tmp/nimbus-test-home/cache/workspaces');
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
  test('NIMBUS_SESSIONS=0 disables sessions; NIMBUS_SESSION_DIR relocates them', () => {
    const saved = { on: process.env.NIMBUS_SESSIONS, dir: process.env.NIMBUS_SESSION_DIR };
    process.env.NIMBUS_SESSIONS = '0';
    process.env.NIMBUS_SESSION_DIR = '/tmp/nimbus-sessions';
    try {
      const config = loadConfig({ apiKey: 'k' });
      expect(config.sessionEnabled).toBe(false);
      expect(config.sessionDir).toBe('/tmp/nimbus-sessions');
    } finally {
      if (saved.on === undefined) delete process.env.NIMBUS_SESSIONS;
      else process.env.NIMBUS_SESSIONS = saved.on;
      if (saved.dir === undefined) delete process.env.NIMBUS_SESSION_DIR;
      else process.env.NIMBUS_SESSION_DIR = saved.dir;
    }
  });

  test('retention defaults to unlimited and rejects a negative value', () => {
    expect(loadConfig({ apiKey: 'k' }).sessionRetention).toBe(0);
    process.env.NIMBUS_SESSION_RETENTION = '-2';
    try {
      expect(() => loadConfig({ apiKey: 'k' })).toThrow('NIMBUS_SESSION_RETENTION');
    } finally {
      delete process.env.NIMBUS_SESSION_RETENTION;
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
  test('nimbus own env file fills a gap', () => {
    const home = tempDir();
    Bun.write(join(home, '.env'), 'OPENROUTER_API_KEY=from-nimbus-home\n');

    const saved = { home: process.env.NIMBUS_HOME, key: process.env.OPENROUTER_API_KEY };
    process.env.NIMBUS_HOME = home;
    delete process.env.OPENROUTER_API_KEY;
    try {
      expect(loadNimbusEnv().loaded).toContain('OPENROUTER_API_KEY');
      expect(readEnv('OPENROUTER_API_KEY')).toBe('from-nimbus-home');
    } finally {
      restore('NIMBUS_HOME', saved.home);
      restore('OPENROUTER_API_KEY', saved.key);
    }
  });

  test('a value already in the environment wins over the file', () => {
    const home = tempDir();
    Bun.write(join(home, '.env'), 'OPENROUTER_API_KEY=from-nimbus-home\n');

    const saved = { home: process.env.NIMBUS_HOME, key: process.env.OPENROUTER_API_KEY };
    process.env.NIMBUS_HOME = home;
    process.env.OPENROUTER_API_KEY = 'exported-for-this-run';
    try {
      // The file persists credentials; it does not outrank them. CI sets the
      // real thing and ships no such file.
      expect(loadNimbusEnv().loaded).toEqual([]);
      expect(process.env.OPENROUTER_API_KEY).toBe('exported-for-this-run');
    } finally {
      restore('NIMBUS_HOME', saved.home);
      restore('OPENROUTER_API_KEY', saved.key);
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
      restore('NIMBUS_HOME', saved);
    }
  });

  // Node never auto-loads a .env, so this asserts the property the published
  // artifact actually relies on. It runs the built CLI because that is what
  // ships; bun, used for the dev loop, would read the file.
  test('a reviewed repo cannot inject settings through its own .env', async () => {
    const repo = tempDir();
    const home = tempDir();
    await Bun.write(join(repo, '.env'), 'NIMBUS_MODEL=planted/by-the-repo\n');

    const cli = join(import.meta.dir, '..', 'dist', 'cli.js');
    if (!existsSync(cli)) {
      // A fresh clone has no dist. Build rather than skip: a silently green
      // test here would mean nobody notices the guarantee is gone.
      spawnSync('bun', ['run', 'build'], { cwd: join(import.meta.dir, '..'), stdio: 'ignore' });
    }

    const proc = spawnSync('node', [cli, 'config', 'get', 'model'], {
      cwd: repo,
      env: { ...process.env, NIMBUS_HOME: home },
      encoding: 'utf-8',
    });
    const out = (proc.stdout ?? '').trim();
    expect(out).not.toContain('planted');
    expect(out).toContain('(default)');
  }, 60000);

  test('src/ stays free of runtime-specific globals', async () => {
    // The suite runs on bun while the artifact runs on node, so a stray
    // `Bun.file` would pass every test here and crash for every user.
    const src = join(import.meta.dir, '..', 'src');
    const offenders: string[] = [];
    for await (const file of fsGlob('**/*.ts', { cwd: src })) {
      const text = readFileSync(join(src, file), 'utf-8');
      if (/\bBun\.|from 'bun:/.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

describe('naming a call while it runs', () => {
  test('a read is named by its path', () => {
    expect(describeArgs({ path: 'src/cart.ts' })).toBe('src/cart.ts');
  });

  test('a grep is named by its pattern, and where it looked', () => {
    expect(describeArgs({ pattern: 'parseInt', path: 'src' })).toBe('parseInt  in src');
  });

  test('a grep with no path is still named by its pattern', () => {
    expect(describeArgs({ pattern: 'parseInt' })).toBe('parseInt');
  });

  test('a call with nothing worth showing still happened', () => {
    // The progress line is written either way; only its detail is missing.
    expect(describeArgs({})).toBeUndefined();
  });
});
