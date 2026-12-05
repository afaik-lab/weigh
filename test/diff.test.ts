// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { collectDiff, defaultBase, workingState } from '../src/diff.js';

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'weigh-diff-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  const proc = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  return (proc.stdout ?? '').trim();
}

function write(root: string, path: string, content: string): void {
  writeFileSync(join(root, path), content);
}

function commit(root: string, message: string): void {
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', message]);
}

/** main with one commit; a `feature` branch is the caller's to create. */
function repo(): string {
  const dir = tempDir();
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'test']);
  write(dir, 'keep.ts', 'a\nb\nc\n');
  write(dir, 'gone.ts', 'old\n');
  commit(dir, 'base');
  return dir;
}

describe('diff collection', () => {
  test('classifies each kind of change and maps added lines to the head file', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'keep.ts', 'a\nB\nc\nd\n');
    git(root, ['rm', '-q', 'gone.ts']);
    write(root, 'added.ts', 'export const n = 1;\n');
    commit(root, 'work');

    const diff = collectDiff({ root, base: 'main' });
    const byPath = Object.fromEntries(diff.files.map((f) => [f.path, f]));

    expect(byPath['added.ts']!.status).toBe('added');
    expect(byPath['gone.ts']!.status).toBe('deleted');
    expect(byPath['keep.ts']!.status).toBe('modified');

    // "B" replaced line 2 and "d" was appended as line 4, in the head tree.
    expect(byPath['keep.ts']!.hunks.flatMap((h) => h.addedLines)).toEqual([2, 4]);
    expect(byPath['keep.ts']!.hunks[0]!.text).toContain('+B');
  });

  test('a rename is one file, not a delete and an add', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    git(root, ['mv', 'keep.ts', 'renamed.ts']);
    commit(root, 'rename');

    const diff = collectDiff({ root, base: 'main' });
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]!.status).toBe('renamed');
    expect(diff.files[0]!.path).toBe('renamed.ts');
    expect(diff.files[0]!.previousPath).toBe('keep.ts');
  });

  test('binary files are flagged rather than shown as empty', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    writeFileSync(join(root, 'logo.png'), Buffer.from([0, 1, 2, 3, 0, 255]));
    commit(root, 'binary');

    const file = collectDiff({ root, base: 'main' }).files.find((f) => f.path === 'logo.png')!;
    // Without this it is indistinguishable from an empty new file: both parse
    // to a file with no hunks.
    expect(file.binary).toBe(true);
    expect(file.hunks).toEqual([]);
  });

  test('work that landed on the base after branching is not attributed to the branch', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'mine.ts', 'branch work\n');
    commit(root, 'branch work');

    git(root, ['checkout', '-q', 'main']);
    write(root, 'theirs.ts', 'landed on main after I branched\n');
    commit(root, 'main moves on');
    git(root, ['checkout', '-q', 'feature']);

    const diff = collectDiff({ root, base: 'main' });
    const paths = diff.files.map((f) => f.path);

    // Three-dot: compared against the merge base, which is what GitHub renders
    // for a pull request. A two-dot diff would show theirs.ts as a deletion.
    expect(paths).toEqual(['mine.ts']);
    expect(diff.mergeBase).not.toBe(diff.baseSha);
  });
});

describe('since the last review', () => {
  test('shows only what changed after that commit, with the branch facts unchanged', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'reviewed.ts', 'reviewed once\n');
    write(root, 'keep.ts', 'a\nB\nc\n');
    commit(root, 'first round');
    const reviewed = git(root, ['rev-parse', 'HEAD']);

    write(root, 'keep.ts', 'a\nB\nc\nfix\n');
    commit(root, 'address comments');

    const full = collectDiff({ root, base: 'main' });
    const delta = collectDiff({ root, base: 'main', since: reviewed });

    expect(full.files.map((f) => f.path).sort()).toEqual(['keep.ts', 'reviewed.ts']);
    expect(delta.files.map((f) => f.path)).toEqual(['keep.ts']);
    expect(delta.files[0]!.hunks[0]!.addedLines).toEqual([4]);
    expect(delta.since).toBe(reviewed);
    // What decides whether two reviews are of the same change does not move.
    expect(delta.mergeBase).toBe(full.mergeBase);
    expect(delta.baseSha).toBe(full.baseSha);
    expect(delta.headSha).toBe(full.headSha);
    expect(full.since).toBeUndefined();
  });

  test('covers uncommitted work too, untracked files included', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'reviewed.ts', 'reviewed once\n');
    commit(root, 'first round');
    const reviewed = git(root, ['rev-parse', 'HEAD']);

    write(root, 'keep.ts', 'a\nEDITED\nc\n');
    write(root, 'new.ts', 'brand new\n');

    const delta = collectDiff({ root, base: 'main', since: reviewed, includeUncommitted: true });
    expect(delta.files.map((f) => f.path).sort()).toEqual(['keep.ts', 'new.ts']);
    expect(delta.headSha).toBeNull();
  });

  test('a branch rewritten after the review still diffs against what was reviewed', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'reviewed.ts', 'reviewed once\n');
    commit(root, 'first round');
    const reviewed = git(root, ['rev-parse', 'HEAD']);

    // An amend: the reviewed commit is no longer an ancestor of the head.
    write(root, 'reviewed.ts', 'reviewed once, then amended\n');
    git(root, ['commit', '-qa', '--amend', '-m', 'first round, amended']);

    const delta = collectDiff({ root, base: 'main', since: reviewed });
    expect(delta.files.map((f) => f.path)).toEqual(['reviewed.ts']);
  });

  test('a base merged in since is left out, and only the author’s changes are shown', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'reviewed.ts', 'reviewed once\n');
    commit(root, 'first round');
    const reviewed = git(root, ['rev-parse', 'HEAD']);
    const then = collectDiff({ root, base: 'main' }).mergeBase;

    git(root, ['checkout', '-q', 'main']);
    write(root, 'landed.ts', 'someone else’s work\n');
    commit(root, 'landed on main');
    git(root, ['checkout', '-q', 'feature']);
    git(root, ['merge', '-q', '--no-edit', 'main']);
    write(root, 'reviewed.ts', 'reviewed once, then fixed\n');
    commit(root, 'address comments');

    const plain = collectDiff({ root, base: 'main', since: reviewed });
    const delta = collectDiff({ root, base: 'main', since: reviewed, sinceMergeBase: then });

    // Without the old merge base, the merge reads as the author's change.
    expect(plain.files.map((f) => f.path).sort()).toEqual(['landed.ts', 'reviewed.ts']);
    expect(delta.files.map((f) => f.path)).toEqual(['reviewed.ts']);
    expect(delta.mergeBase).not.toBe(then);
    expect(delta.since).toBe(reviewed);
  });

  test('a rebase onto the moved base shows only what the rebase did not bring', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'reviewed.ts', 'reviewed once\n');
    commit(root, 'first round');
    const reviewed = git(root, ['rev-parse', 'HEAD']);
    const then = collectDiff({ root, base: 'main' }).mergeBase;

    git(root, ['checkout', '-q', 'main']);
    write(root, 'landed.ts', 'someone else’s work\n');
    commit(root, 'landed on main');
    git(root, ['checkout', '-q', 'feature']);
    git(root, ['rebase', '-q', 'main']);

    const delta = collectDiff({ root, base: 'main', since: reviewed, sinceMergeBase: then });
    expect(delta.files).toEqual([]);
  });

  test('a file the base merge conflicts on is shown whole, and the rest only since', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'keep.ts', 'a\nFEATURE\nc\n');
    write(root, 'reviewed.ts', 'reviewed once\n');
    commit(root, 'first round');
    const reviewed = git(root, ['rev-parse', 'HEAD']);
    const then = collectDiff({ root, base: 'main' }).mergeBase;

    git(root, ['checkout', '-q', 'main']);
    write(root, 'keep.ts', 'a\nMAIN\nc\n');
    write(root, 'landed.ts', 'someone else\u2019s work\n');
    commit(root, 'conflicting change on main');
    git(root, ['checkout', '-q', 'feature']);
    git(root, ['merge', '-q', '--no-edit', 'main']);
    write(root, 'keep.ts', 'a\nRESOLVED\nc\n');
    write(root, 'reviewed.ts', 'reviewed once, then fixed\n');
    commit(root, 'resolve, and fix');

    const delta = collectDiff({ root, base: 'main', since: reviewed, sinceMergeBase: then });
    expect(delta.files.map((f) => f.path).sort()).toEqual(['keep.ts', 'reviewed.ts']);
    // Against the new merge base, as a first review would show it, with no
    // conflict markers from the tree in between.
    const keep = delta.files.find((f) => f.path === 'keep.ts')!.hunks.map((h) => h.text).join('\n');
    expect(keep).toContain('-MAIN');
    expect(keep).toContain('+RESOLVED');
    expect(keep).not.toContain('<<<<<<<');
  });

  test('a commit this repository does not have is rejected by name', () => {
    const root = repo();
    expect(() => collectDiff({ root, base: 'main', since: 'deadbeef'.repeat(5) })).toThrow(
      'The last reviewed commit is not a commit in this repository',
    );
  });
});

describe('uncommitted work', () => {
  test('is excluded by default and included on request', () => {
    const root = repo();
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'committed.ts', 'in a commit\n');
    commit(root, 'work');
    write(root, 'keep.ts', 'a\nEDITED\nc\n');

    const committedOnly = collectDiff({ root, base: 'main' });
    expect(committedOnly.files.map((f) => f.path)).toEqual(['committed.ts']);
    expect(committedOnly.headSha).not.toBeNull();

    const withTree = collectDiff({ root, base: 'main', includeUncommitted: true });
    expect(withTree.files.map((f) => f.path).sort()).toEqual(['committed.ts', 'keep.ts']);
    // There is no commit under review, so there is no head SHA to report.
    expect(withTree.headSha).toBeNull();
  });

  test('an untracked file is reviewed as an addition, not silently skipped', () => {
    const root = repo();
    write(root, 'brand-new.ts', 'export const fresh = true;\n');

    // `git diff <commit>` never shows untracked files, so a new file — the most
    // review-worthy thing in uncommitted work — would go unread while the run
    // still claimed to have covered the change.
    const diff = collectDiff({ root, base: 'main', includeUncommitted: true });
    const file = diff.files.find((f) => f.path === 'brand-new.ts');
    expect(file?.status).toBe('added');
    expect(file?.hunks[0]!.text).toContain('+export const fresh = true;');
  });

  test('working state separates staged, unstaged and untracked', () => {
    const root = repo();
    expect(workingState(root).clean).toBe(true);

    write(root, 'keep.ts', 'a\nstaged\nc\n');
    git(root, ['add', 'keep.ts']);
    write(root, 'gone.ts', 'edited after staging nothing\n');
    write(root, 'new.ts', 'untracked\n');

    const state = workingState(root);
    expect(state.staged).toEqual(['keep.ts']);
    expect(state.unstaged).toEqual(['gone.ts']);
    expect(state.untracked).toEqual(['new.ts']);
    expect(state.clean).toBe(false);
  });
});

describe('base resolution', () => {
  test('falls back to main when there is no remote', () => {
    expect(defaultBase(repo())).toBe('main');
  });

  test('prefers what the remote calls its default branch', () => {
    const root = repo();
    git(root, ['update-ref', 'refs/remotes/origin/trunk', 'HEAD']);
    git(root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
    expect(defaultBase(root)).toBe('origin/trunk');
  });

  test('says so rather than producing an empty diff', () => {
    const root = repo();
    git(root, ['branch', '-m', 'main', 'something-else']);
    expect(() => defaultBase(root)).toThrow('Could not determine a base branch');
  });

  test('a base that is not a commit is rejected by name', () => {
    expect(() => collectDiff({ root: repo(), base: 'no-such-branch' })).toThrow('not a commit');
  });

  test('unrelated histories are explained, not diffed', () => {
    const root = repo();
    git(root, ['checkout', '-q', '--orphan', 'unrelated']);
    write(root, 'other.ts', 'no shared history\n');
    commit(root, 'orphan');
    expect(() => collectDiff({ root, base: 'main' })).toThrow('share no history');
  });
});

describe('reading a diff must not run the repository\u2019s code', () => {
  test('a textconv filter configured in the repository is refused', () => {
    const root = repo();
    const marker = join(tempDir(), 'executed');

    // .gitattributes routes a path through a named diff driver; the driver's
    // textconv is a shell command git runs while producing the patch.
    write(root, '.gitattributes', '*.ts diff=trap\n');
    // Through `git config` rather than by appending: a ';' in a config file
    // starts a comment, which silently truncates the command and makes the
    // control pass for the wrong reason.
    git(root, ['config', 'diff.trap.textconv', `sh -c 'touch ${marker}; cat'`]);
    git(root, ['checkout', '-qb', 'feature']);
    write(root, 'keep.ts', 'a\nchanged\nc\n');
    commit(root, 'work');

    // Control: this is live, and git will happily run it.
    spawnSync('git', ['diff', 'main...feature'], { cwd: root, encoding: 'utf-8' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker, { force: true });

    collectDiff({ root, base: 'main' });
    expect(existsSync(marker)).toBe(false);
  });
});
