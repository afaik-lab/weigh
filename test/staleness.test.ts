// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Claim, Staleness } from '../src/knowledge/index.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  const proc = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (proc.status !== 0) throw new Error(`git ${args.join(' ')}: ${proc.stderr}`);
  return proc.stdout.trim();
}

/** A repository with two files, one commit, and that commit's sha. */
function repo(): { root: string; first: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nimbus-stale-')));
  temps.push(root);
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(root, 'b.ts'), 'export const b = 1;\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'one']);
  return { root, first: git(root, ['rev-parse', 'HEAD']) };
}

function commit(root: string, file: string, text: string): string {
  writeFileSync(join(root, file), text);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', `change ${file}`]);
  return git(root, ['rev-parse', 'HEAD']);
}

const claimOn = (evidence: string[], commitSha?: string) =>
  Claim.parse({ kind: 'convention', statement: 'Exports are named', evidence }, new Date(), commitSha);

describe('which claims are worth reading again', () => {
  test('a claim whose cited files did not change is left alone', () => {
    const { root, first } = repo();
    commit(root, 'b.ts', 'export const b = 2;\n');
    expect(new Staleness(root).check([claimOn(['a.ts:1-1'], first)])).toEqual([]);
  });

  test('a claim whose cited file changed is stale, and says which file', () => {
    const { root, first } = repo();
    commit(root, 'a.ts', 'export const a = 2;\n');
    const [stale] = new Staleness(root).check([claimOn(['a.ts:1-1', 'b.ts'], first)]);
    expect(stale!.reason).toBe('changed');
    expect(stale!.changed).toEqual(['a.ts']);
  });

  test('an uncommitted edit does not make a claim stale: a stamp can only name a commit', () => {
    const { root, first } = repo();
    writeFileSync(join(root, 'a.ts'), 'export const a = 3;\n');
    expect(new Staleness(root).check([claimOn(['a.ts'], first)])).toEqual([]);
  });

  test('uncommitted names the files whose working copy differs from HEAD', () => {
    // What `context confirm` refuses on, staged or not.
    const { root } = repo();
    writeFileSync(join(root, 'a.ts'), 'export const a = 3;\n');
    writeFileSync(join(root, 'b.ts'), 'export const b = 3;\n');
    git(root, ['add', 'b.ts']);
    expect([...new Staleness(root).uncommitted()].sort()).toEqual(['a.ts', 'b.ts']);
  });

  test('a cited file that was moved away is stale under the name the claim cites', () => {
    const { root, first } = repo();
    renameSync(join(root, 'a.ts'), join(root, 'c.ts'));
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'move']);
    expect(new Staleness(root).check([claimOn(['a.ts'], first)])[0]!.changed).toEqual(['a.ts']);
  });

  test('a claim with no commit is stale, since nothing says when it last held', () => {
    const { root } = repo();
    expect(new Staleness(root).check([claimOn(['a.ts'])])[0]!.reason).toBe('unstamped');
  });

  test('a commit the repository does not have is stale, not an error', () => {
    const { root } = repo();
    const [stale] = new Staleness(root).check([claimOn(['a.ts'], 'deadbeef')]);
    expect(stale!.reason).toBe('unknown-commit');
    expect(Staleness.describe(stale!)).toContain('not in this repository');
  });

  test('a claim verified after its files changed is not stale again', () => {
    // The point of `context confirm`: a refresh that kept a claim does not
    // get handed it again until its files change after that.
    const { root, first } = repo();
    const second = commit(root, 'a.ts', 'export const a = 2;\n');
    const written = claimOn(['a.ts'], first);
    expect(new Staleness(root).check([written])).toHaveLength(1);
    expect(new Staleness(root).check([written.verifiedAt(second)])).toEqual([]);
  });

  test('order is kept, and only stale claims come back', () => {
    const { root, first } = repo();
    commit(root, 'a.ts', 'export const a = 2;\n');
    commit(root, 'b.ts', 'export const b = 2;\n');
    const one = claimOn(['a.ts'], first);
    const two = claimOn(['b.ts'], git(root, ['rev-parse', 'HEAD']));
    const three = claimOn(['b.ts'], first);
    expect(new Staleness(root).check([one, two, three]).map((s) => s.claim)).toEqual([one, three]);
  });
});
