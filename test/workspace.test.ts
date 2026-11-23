// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { resolveTarget } from '../src/target.js';
import { createWorkspace } from '../src/workspace.js';

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'weigh-ws-'));
  temps.push(dir);
  return dir;
}

function restore(key: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
}

function git(cwd: string, args: string[]): string {
  const proc = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  return (proc.stdout ?? '').trim();
}

/** A real repository on disk: worktree behaviour cannot be faked convincingly. */
function repo(opts?: { submodule?: boolean }): string {
  const dir = tempDir();
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'test']);
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'committed.ts'), 'export const committed = true;\n');
  if (opts?.submodule) {
    writeFileSync(join(dir, '.gitmodules'), '[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = https://example.com/lib.git\n');
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'initial']);
  return dir;
}

const homes: string[] = [];
/**
 * Runs `fn` with its own WEIGH_HOME, as on a developer's machine. CI and
 * GITHUB_ACTIONS are cleared because on a runner they make every workspace
 * in-place, and these tests are about the worktree a laptop gets.
 */
function withHome<T>(fn: () => T): T {
  const previous = { home: process.env.WEIGH_HOME, ci: process.env.CI, actions: process.env.GITHUB_ACTIONS };
  const home = tempDir();
  homes.push(home);
  process.env.WEIGH_HOME = home;
  delete process.env.CI;
  delete process.env.GITHUB_ACTIONS;
  try {
    return fn();
  } finally {
    restore('WEIGH_HOME', previous.home);
    restore('CI', previous.ci);
    restore('GITHUB_ACTIONS', previous.actions);
  }
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('workspace mode selection', () => {
  test('uncommitted work is reviewed in place', () => {
    const target = resolveTarget({ repo: repo() });
    const ws = createWorkspace({ target, includeUncommitted: true });
    // Uncommitted changes are not in the object store, so there is nothing for
    // a worktree to check out.
    expect(ws.mode).toBe('in-place');
    expect(ws.root).toBe(target.root);
  });

  test("a CI runner's checkout is already isolated", () => {
    const previous = process.env.GITHUB_ACTIONS;
    process.env.GITHUB_ACTIONS = 'true';
    try {
      const ws = createWorkspace({ target: resolveTarget({ repo: repo() }) });
      expect(ws.mode).toBe('in-place');
      expect(ws.reason).toContain('CI');
    } finally {
      restore('GITHUB_ACTIONS', previous);
    }
  });

  test('a repository with no commits has nothing to check out', () => {
    const dir = tempDir();
    git(dir, ['init', '-q', '-b', 'main']);
    const target = resolveTarget({ repo: dir });
    expect(target.head).toBeNull();
    expect(createWorkspace({ target }).mode).toBe('in-place');
  });
});

describe('worktree workspaces', () => {
  test('checks out the reviewed commit without disturbing the source tree', () => {
    withHome(() => {
      const source = repo();
      // Sitting on the branch under review, with dirty state — the normal case.
      writeFileSync(join(source, 'src', 'uncommitted.ts'), 'work in progress\n');
      const target = resolveTarget({ repo: source });
      const ws = createWorkspace({ target });

      expect(ws.mode).toBe('worktree');
      expect(ws.sha).toBe(target.head);
      expect(readFileSync(join(ws.root, 'src', 'committed.ts'), 'utf-8')).toContain('committed');
      // Only what was committed: the dirty file stays behind.
      expect(existsSync(join(ws.root, 'src', 'uncommitted.ts'))).toBe(false);

      // The source repository is untouched: same branch, same dirty file.
      expect(git(source, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main');
      expect(existsSync(join(source, 'src', 'uncommitted.ts'))).toBe(true);

      ws.cleanup();
      expect(existsSync(ws.root)).toBe(false);
      expect(git(source, ['worktree', 'list'])).not.toContain(ws.root);
    });
  });

  test('the checked-out branch does not collide, because no branch is claimed', () => {
    withHome(() => {
      const source = repo();
      const target = resolveTarget({ repo: source });

      // `git worktree add <path> main` fails outright while main is checked
      // out. Detaching at the SHA is what makes the common case work at all.
      const naive = spawnSync('git', ['worktree', 'add', join(tempDir(), 'naive'), 'main'], {
        cwd: source,
        encoding: 'utf-8',
      });
      expect(naive.status).not.toBe(0);
      expect(naive.stderr).toContain('already used by worktree');

      const ws = createWorkspace({ target });
      expect(git(ws.root, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('HEAD'); // detached
      ws.cleanup();
    });
  });

  test('a second review of the same commit reuses the tree and cannot delete it', () => {
    withHome(() => {
      const target = resolveTarget({ repo: repo() });
      const first = createWorkspace({ target });
      const second = createWorkspace({ target });

      expect(second.root).toBe(first.root);
      expect(second.reason).toContain('reusing');

      // Cleanup removes only what the call created; otherwise a concurrent
      // review of the same commit gets its tree deleted out from under it.
      second.cleanup();
      expect(existsSync(first.root)).toBe(true);

      first.cleanup();
      expect(existsSync(first.root)).toBe(false);
    });
  });

  test('a workspace deleted by hand does not block the next run', () => {
    withHome(() => {
      const target = resolveTarget({ repo: repo() });
      const first = createWorkspace({ target });
      const path = first.root;

      // Leaves a stale registration that makes `worktree add` refuse the path.
      rmSync(path, { recursive: true, force: true });

      const second = createWorkspace({ target });
      expect(second.root).toBe(path);
      expect(existsSync(join(path, 'src', 'committed.ts'))).toBe(true);
      second.cleanup();
    });
  });

  test('forcing a worktree with no commit fails loudly', () => {
    withHome(() => {
      const dir = tempDir();
      git(dir, ['init', '-q', '-b', 'main']);
      const target = resolveTarget({ repo: dir });
      expect(() => createWorkspace({ target, mode: 'worktree' })).toThrow('needs a commit');
    });
  });
});

describe('submodules', () => {
  test('are reported rather than initialised', () => {
    withHome(() => {
      const target = resolveTarget({ repo: repo({ submodule: true }) });
      const ws = createWorkspace({ target });
      // Initialising them would mean network access and arbitrary checkout
      // hooks for code Weigh only intends to read.
      expect(ws.submodules).toEqual(['vendor/lib']);
      expect(existsSync(join(ws.root, 'vendor', 'lib', '.git'))).toBe(false);
      ws.cleanup();
    });
  });

  test('a repository without them reports none', () => {
    withHome(() => {
      const ws = createWorkspace({ target: resolveTarget({ repo: repo() }) });
      expect(ws.submodules).toEqual([]);
      ws.cleanup();
    });
  });
});
