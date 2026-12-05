// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { COMMANDS, Help } from '../src/help/index.js';
import { VERSION } from '../src/version.js';

const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
const run = (...args: string[]) =>
  spawnSync('bun', ['--env-file=/dev/null', cli, ...args], { encoding: 'utf-8', env: { ...process.env, WEIGH_MEMORY: '0' } });

const help = new Help();
const everything = [help.overview(), ...COMMANDS.map((c) => c.render())].join('\n');

describe('help', () => {
  test('has an entry for every command the CLI dispatches', () => {
    expect(COMMANDS.map((c) => c.name).sort()).toEqual(
      ['answer', 'ask', 'config', 'context', 'corrections', 'doctor', 'memory', 'models', 'review', 'sessions', 'show'],
    );
  });

  test('lists every command in the overview', () => {
    for (const c of COMMANDS) expect(help.overview()).toContain(`  ${c.name} `);
  });

  test("opens each command's help with its usage", () => {
    for (const c of COMMANDS) expect(help.for(c.name)).toStartWith(`Usage: weigh ${c.name}`);
  });

  test('falls back to nothing for a name that is not a command', () => {
    expect(help.for('nosuch')).toBeUndefined();
    expect(help.for(undefined)).toBeUndefined();
  });

  // A flag added to the parser and to no help text is a flag nobody finds.
  test('documents every flag the CLI parses', () => {
    const source = readFileSync(cli, 'utf-8');
    const block = source.slice(source.indexOf('options: {'), source.indexOf('allowPositionals'));
    const flags = [...block.matchAll(/^\s+'?([a-z-]+)'?: \{ type:/gm)].map((m) => m[1]!);
    expect(flags.length).toBeGreaterThan(20);
    for (const flag of flags) expect(everything).toContain(`--${flag}`);
  });
});

describe('the CLI', () => {
  test('prints a command\'s help for <command> --help and help <command>', () => {
    for (const args of [['review', '--help'], ['help', 'review'], ['review', '-h']]) {
      const out = run(...args);
      expect(out.status).toBe(0);
      expect(out.stdout).toStartWith('Usage: weigh review');
    }
  }, 20_000);

  test('prints the overview for --help, a bare help, or an unknown command', () => {
    for (const args of [['--help'], ['help'], ['nosuch', '--help']]) {
      const out = run(...args);
      expect(out.status).toBe(0);
      expect(out.stdout).toStartWith('Usage: weigh <command>');
    }
  }, 20_000);

  // These used to fall through to a prompt and call the model.
  test('prints a group\'s help when no verb follows it', () => {
    for (const name of ['config', 'memory', 'context', 'sessions', 'corrections']) {
      const out = run(name);
      expect(out.status).toBe(0);
      expect(out.stdout).toStartWith(`Usage: weigh ${name}`);
    }
  }, 30_000);

  test('refuses a verb a group does not have', () => {
    const out = run('config', 'nosuch');
    expect(out.status).toBe(1);
    expect(out.stdout).toBe('');
    expect(out.stderr).toContain('weigh config has no "nosuch"');
  }, 20_000);

  test('refuses ask with no question, before calling a model', () => {
    const out = spawnSync('bun', ['--env-file=/dev/null', cli, 'ask'], {
      encoding: 'utf-8',
      input: '',
      env: { ...process.env, WEIGH_MEMORY: '0' },
    });
    expect(out.status).toBe(1);
    expect(out.stderr).toContain('no prompt provided');
  }, 20_000);

  test('prints the version', () => {
    expect(run('--version').stdout).toBe(`${VERSION}\n`);
    expect(run('-v').stdout).toBe(`${VERSION}\n`);
    expect(JSON.parse(run('--version', '--json').stdout)).toEqual({ version: VERSION });
  }, 20_000);
});
