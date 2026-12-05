// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { spawnSync } from 'child_process';
import { readProfile } from '../src/profile.js';
import { buildContext, renderContext } from '../src/context.js';
import { collectDiff } from '../src/diff.js';
import { resolveTarget } from '../src/target.js';
import { createWorkspace } from '../src/workspace.js';

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'weigh-ctx-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  return (spawnSync('git', args, { cwd, encoding: 'utf-8' }).stdout ?? '').trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

describe('repo profile', () => {
  test('reads what the repository says about itself', () => {
    const root = tempDir();
    write(root, 'package.json', JSON.stringify({
      type: 'module',
      engines: { node: '>=22' },
      scripts: { test: 'vitest run', lint: 'eslint .', dev: 'vite' },
      devDependencies: { vitest: '^2.0.0' },
    }));
    write(root, 'tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } }));
    write(root, 'pnpm-lock.yaml', 'lockfileVersion: 9\n');
    write(root, 'src/thing.test.ts', 'test("x", () => {});');

    const profile = readProfile(root);
    expect(profile.languages).toEqual(['javascript', 'typescript']);
    expect(profile.packageManager).toBe('pnpm');
    expect(profile.testFramework).toBe('vitest');
    expect(profile.testConvention).toBe('*.test.*');
    expect(profile.conventions).toContain('TypeScript strict mode');
    // Only the commands a reviewer would cite; `dev` is noise.
    expect(Object.keys(profile.scripts).sort()).toEqual(['lint', 'test']);
  });

  test('a test convention is read from the tests that exist, not asserted', () => {
    const root = tempDir();
    write(root, 'go.mod', 'module example.com/x\n');
    write(root, 'thing_test.go', 'package x\n');
    write(root, 'other_test.go', 'package x\n');
    expect(readProfile(root).testConvention).toBe('*_test.go');
  });

  test('an unrecognised repository profiles as empty rather than guessing', () => {
    const profile = readProfile(tempDir());
    expect(profile.languages).toEqual([]);
    expect(profile.packageManager).toBeNull();
    expect(profile.testConvention).toBeNull();
  });
});

/** A repository with a committed base and a branch that changes several files. */
function changedRepo(): string {
  const root = tempDir();
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'test']);
  write(root, 'package.json', JSON.stringify({ name: 'fixture' }));
  write(root, 'src/app.ts', 'export const app = 1;\n');
  write(root, 'pnpm-lock.yaml', 'lockfileVersion: 9\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);

  git(root, ['checkout', '-qb', 'feature']);
  write(root, 'src/app.ts', 'export const app = 2;\n');
  write(root, 'pnpm-lock.yaml', 'lockfileVersion: 9\nchanged: true\n');
  writeFileSync(join(root, 'logo.png'), Buffer.from([0, 1, 2, 3, 0, 255]));
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'work']);
  return root;
}

function contextFor(root: string, diffBudget?: number) {
  const target = resolveTarget({ repo: root });
  const workspace = createWorkspace({ target, mode: 'in-place' });
  const diff = collectDiff({ root, base: 'main' });
  return buildContext({
    target,
    workspace,
    diff,
    profile: readProfile(root),
    ...(diffBudget !== undefined && { diffBudget }),
  });
}

describe('review context', () => {
  test('every changed file is listed, whatever fits is inlined', () => {
    const context = contextFor(changedRepo());
    const paths = context.files.map((f) => f.path);

    expect(paths).toContain('src/app.ts');
    expect(paths).toContain('pnpm-lock.yaml');
    expect(context.totals.files).toBe(3);

    // The model decides what to read; nothing is hidden from it.
    const rendered = renderContext(context);
    for (const path of paths) expect(rendered).toContain(path);
  });

  test('source comes before generated, so a tight budget is spent on code', () => {
    const context = contextFor(changedRepo());
    const order = context.files.map((f) => f.path);
    expect(order.indexOf('src/app.ts')).toBeLessThan(order.indexOf('pnpm-lock.yaml'));
  });

  test('a binary file is named but never inlined', () => {
    const file = contextFor(changedRepo()).files.find((f) => f.path === 'logo.png')!;
    expect(file.binary).toBe(true);
    expect(file.inlined).toBe(false);
    expect(renderContext(contextFor(changedRepo()))).toContain('binary, no diff');
  });

  test('a budget too small to hold everything defers, and says which files', () => {
    const context = contextFor(changedRepo(), 80);
    const deferred = context.files.filter((f) => !f.inlined);

    expect(deferred.length).toBeGreaterThan(0);
    expect(context.estimate.filesOmitted).toBe(deferred.length);
    // Silently dropping a file would read as "I reviewed everything".
    expect(renderContext(context)).toContain('diff not inlined');
  });

  test('carries the facts a reviewer needs before opening anything', () => {
    const root = changedRepo();
    const context = contextFor(root);
    const rendered = renderContext(context);

    expect(rendered).toContain('# Repository');
    expect(rendered).toContain('# Change under review');
    expect(rendered).toContain('# Files changed');
    expect(rendered).toContain(context.repo.mergeBase.slice(0, 8));
    expect(context.estimate.approxTokens).toBeGreaterThan(0);
    expect(context.estimate.chars).toBe(rendered.length);
  });

  test('a continuation says it is showing only what changed since the last review', () => {
    const root = changedRepo();
    const reviewed = git(root, ['rev-parse', 'HEAD']);
    write(root, 'src/app.ts', 'export const app = 3;\n');
    git(root, ['commit', '-qam', 'fix']);

    const target = resolveTarget({ repo: root });
    const workspace = createWorkspace({ target, mode: 'in-place' });
    const context = buildContext({
      target,
      workspace,
      diff: collectDiff({ root, base: 'main', since: reviewed }),
      profile: readProfile(root),
      since: { review: 'r1', sha: reviewed },
    });
    const rendered = renderContext(context);

    expect(context.files.map((f) => f.path)).toEqual(['src/app.ts']);
    expect(context.since).toEqual({ review: 'r1', sha: reviewed });
    expect(rendered).toContain('# Changes since the last review');
    expect(rendered).toContain('# Files changed since the last review');
    expect(rendered).toContain(`${reviewed.slice(0, 8)} → ${context.repo.headSha!.slice(0, 8)}`);
    // The whole branch is still named, so the model knows the narrow view is narrow.
    expect(rendered).toContain(context.repo.mergeBase.slice(0, 8));
    expect(rendered).not.toContain('# Change under review');
    expect(rendered).not.toContain('The base has moved on');
  });

  test('a continuation across a moved base says what it left out', () => {
    const root = changedRepo();
    const reviewed = git(root, ['rev-parse', 'HEAD']);
    write(root, 'src/app.ts', 'export const app = 3;\n');
    git(root, ['commit', '-qam', 'fix']);

    const target = resolveTarget({ repo: root });
    const workspace = createWorkspace({ target, mode: 'in-place' });
    const context = buildContext({
      target,
      workspace,
      diff: collectDiff({ root, base: 'main', since: reviewed }),
      profile: readProfile(root),
      since: { review: 'r1', sha: reviewed, movedFrom: { base: 'origin/stacked', mergeBase: 'bbbbbbbbbbbb' } },
    });

    expect(renderContext(context)).toContain(
      'That review was against origin/stacked (merge base bbbbbbbb). The base has moved on since, and what it brought in is left out of what is shown here.',
    );
  });

  test('submodules are declared as unreadable rather than left to be guessed at', () => {
    const root = changedRepo();
    write(root, '.gitmodules', '[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = https://example.com/l.git\n');
    const target = resolveTarget({ repo: root });
    const workspace = createWorkspace({ target, mode: 'in-place' });
    const context = buildContext({
      target,
      workspace,
      diff: collectDiff({ root, base: 'main' }),
      profile: readProfile(root),
    });
    expect(renderContext(context)).toContain('Submodules (not checked out');
  });
});
