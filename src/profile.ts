// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';

/**
 * What kind of repository this is, read from the files already on disk.
 *
 * Standing context for the review, so the model is not rediscovering "this is
 * a Bun project that uses Zod and Biome" from first principles on every run.
 * Deterministic and free — no model call, a handful of file reads.
 *
 * Deliberately shallow. Anything that needs judgement belongs to the review
 * itself, and anything that needs a scan of the whole tree costs more than the
 * fact is worth.
 */
export interface RepoProfile {
  /** Languages inferred from manifests and config, most likely first. */
  languages: string[];
  packageManager: string | null;
  /** Test runner, when a manifest names one. */
  testFramework: string | null;
  /** How this repository names its tests, e.g. `*.test.ts`. */
  testConvention: string | null;
  /** Commands the repository defines for itself, filtered to the useful ones. */
  scripts: Record<string, string>;
  /** Tooling and settings a reviewer should hold the code to. */
  conventions: string[];
  /** Manifests and config found at the root, in the order they were read. */
  sources: string[];
}

const LOCKFILES: Record<string, string> = {
  'bun.lock': 'bun',
  'bun.lockb': 'bun',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'package-lock.json': 'npm',
  'poetry.lock': 'poetry',
  'uv.lock': 'uv',
  'Cargo.lock': 'cargo',
  'go.sum': 'go',
  'Gemfile.lock': 'bundler',
  'composer.lock': 'composer',
};

const MANIFESTS: Record<string, string> = {
  'package.json': 'javascript',
  'tsconfig.json': 'typescript',
  'pyproject.toml': 'python',
  'setup.py': 'python',
  'Cargo.toml': 'rust',
  'go.mod': 'go',
  Gemfile: 'ruby',
  'composer.json': 'php',
  'pom.xml': 'java',
  'build.gradle': 'java',
  'build.gradle.kts': 'kotlin',
};

/** Test runners, checked against declared dependencies in manifest order. */
const TEST_FRAMEWORKS = ['vitest', 'jest', 'mocha', 'ava', 'jasmine', 'playwright', 'cypress', 'pytest'];

const CONVENTION_FILES: Record<string, string> = {
  'biome.json': 'Biome for lint and format',
  '.eslintrc.json': 'ESLint',
  '.eslintrc.cjs': 'ESLint',
  'eslint.config.js': 'ESLint',
  'eslint.config.mjs': 'ESLint',
  '.prettierrc': 'Prettier',
  'prettier.config.js': 'Prettier',
  'ruff.toml': 'Ruff',
  '.editorconfig': 'EditorConfig',
  'CONTRIBUTING.md': 'CONTRIBUTING.md — house rules worth honouring',
  'CLAUDE.md': 'CLAUDE.md — instructions written for an agent working here',
  '.golangci.yml': 'golangci-lint',
  'rustfmt.toml': 'rustfmt',
};

function readJson(path: string): any | null {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Guesses how tests are named, from the tests that exist.
 *
 * A convention read off the repository beats one asserted by a config file:
 * this is what tells a review whether a changed file has a test beside it.
 */
function testConvention(root: string): string | null {
  const patterns: Array<[RegExp, string]> = [
    [/\.test\.[jt]sx?$/, '*.test.*'],
    [/\.spec\.[jt]sx?$/, '*.spec.*'],
    [/_test\.go$/, '*_test.go'],
    [/^test_.*\.py$/, 'test_*.py'],
    [/_test\.py$/, '*_test.py'],
    [/_spec\.rb$/, '*_spec.rb'],
  ];
  const counts = new Map<string, number>();

  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'vendor') continue;
      if (entry.isDirectory()) {
        walk(join(dir, entry.name), depth + 1);
        continue;
      }
      for (const [re, label] of patterns) {
        if (re.test(entry.name)) counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
  };
  walk(root, 0);

  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return ranked[0]?.[0] ?? null;
}

export function readProfile(root: string): RepoProfile {
  const sources: string[] = [];
  const languages: string[] = [];
  const conventions: string[] = [];
  let packageManager: string | null = null;
  let testFramework: string | null = null;
  let scripts: Record<string, string> = {};

  for (const [file, language] of Object.entries(MANIFESTS)) {
    if (!existsSync(join(root, file))) continue;
    sources.push(file);
    if (!languages.includes(language)) languages.push(language);
  }

  for (const [file, manager] of Object.entries(LOCKFILES)) {
    if (!existsSync(join(root, file))) continue;
    sources.push(file);
    packageManager ??= manager;
  }

  const pkg = readJson(join(root, 'package.json'));
  if (pkg) {
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    testFramework = TEST_FRAMEWORKS.find((f) => f in deps) ?? null;
    // Bun and node ship test runners, so an absent framework is not an absent
    // test suite — fall back to what the repository says `test` means.
    if (!testFramework && typeof pkg.scripts?.test === 'string') {
      testFramework = pkg.scripts.test.includes('bun test') ? 'bun test' : null;
    }
    scripts = Object.fromEntries(
      Object.entries(pkg.scripts ?? {}).filter(([name]) =>
        ['test', 'lint', 'typecheck', 'build', 'format', 'check'].includes(name),
      ),
    ) as Record<string, string>;
    if (pkg.type === 'module') conventions.push('ES modules ("type": "module")');
    if (pkg.engines?.node) conventions.push(`node ${pkg.engines.node}`);
  }

  const tsconfig = readJson(join(root, 'tsconfig.json'));
  if (tsconfig?.compilerOptions?.strict) conventions.push('TypeScript strict mode');

  for (const [file, note] of Object.entries(CONVENTION_FILES)) {
    if (!existsSync(join(root, file))) continue;
    sources.push(file);
    conventions.push(note);
  }

  return {
    languages,
    packageManager,
    testFramework,
    testConvention: testConvention(root),
    scripts,
    conventions,
    sources,
  };
}
