// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { REPO_CONFIG_FILE, loadConfigDetailed } from './config.js';
import { paths } from './paths.js';
import { SETTINGS, SETTINGS_BY_KEY, coerce } from './settings.js';
import type { Source } from './config.js';
import { repoRootOf } from './target.js';

export const CONFIG_VERBS = ['list', 'get', 'set', 'path'] as const;
export type ConfigVerb = (typeof CONFIG_VERBS)[number];

export function isConfigVerb(v: string | undefined): v is ConfigVerb {
  return CONFIG_VERBS.includes(v as ConfigVerb);
}

const REDACTED = '••••••••';

function read(key: string, config: any): unknown {
  return key.split('.').reduce((node, part) => node?.[part], config);
}

/**
 * `weigh config <verb>` — the answer to "why isn't my setting applied?".
 *
 * Provenance is the point: a value is never shown without where it came from,
 * because with this many layers the interesting question is not what a setting is
 * but which layer won.
 */
export async function runConfigCommand(
  verb: ConfigVerb,
  args: string[],
  options: { json: boolean; repo?: string },
): Promise<number> {
  // The repository `--repo` names, else the working directory's: its shared
  // file is a layer, so which repository decides what the answer is.
  const repoRoot = repoRootOf(options.repo);

  if (verb === 'path') {
    const all = {
      home: paths.home(),
      ...(repoRoot && { shared: join(repoRoot, REPO_CONFIG_FILE) }),
      config: paths.config(),
      credentials: paths.envFile(),
      sessions: paths.sessions(),
      reviews: paths.reviews(),
      corrections: paths.corrections(),
      cache: paths.cache(),
      workspaces: paths.workspaces(),
    };
    if (options.json) process.stdout.write(JSON.stringify(all) + '\n');
    else for (const [k, v] of Object.entries(all)) process.stdout.write(`${k.padEnd(12)} ${v}\n`);
    return 0;
  }

  if (verb === 'set') {
    const [key, ...rest] = args;
    const value = rest.join(' ');
    const setting = key ? SETTINGS_BY_KEY.get(key) : undefined;
    if (!setting) {
      process.stderr.write(`Unknown setting: ${key ?? '(none)'}\nTry: weigh config list\n`);
      return 1;
    }
    if (!value) {
      process.stderr.write(`Usage: weigh config set ${key} <value>\n`);
      return 1;
    }
    let parsed: unknown;
    try {
      parsed = coerce(setting, value, setting.key);
    } catch (err: any) {
      process.stderr.write(`${err.message}\n`);
      return 1;
    }

    const file = paths.config();
    const existing = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : {};
    const parts = key!.split('.');
    // The key is already one of SETTINGS, so none of these can arrive. Refused
    // here as well because this is the loop that would write to
    // Object.prototype if one did.
    for (const part of parts) {
      if (part === '__proto__' || part === 'constructor' || part === 'prototype') {
        process.stderr.write(`Unknown setting: ${key}\n`);
        return 1;
      }
    }
    let node = existing;
    for (const part of parts.slice(0, -1)) node = node[part] ??= {};
    node[parts.at(-1)!] = parsed;

    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(existing, null, 2) + '\n');
    process.stdout.write(`${key} = ${setting.secret ? REDACTED : parsed}  → ${file}\n`);
    if (setting.secret) {
      process.stderr.write(`Note: secrets are usually better placed in ${paths.envFile()}\n`);
    }
    return 0;
  }

  const { config, warnings, provenance } = loadConfigDetailed({}, { skipApiKey: true, ...(repoRoot && { repoRoot }) });

  const rows = SETTINGS.filter((s) => !s.key.startsWith('$')).map((s) => {
    const value = read(s.key, config);
    return {
      key: s.key,
      value: s.secret && value ? REDACTED : (value ?? null),
      source: (provenance.get(s.key) ?? 'default') as Source,
      env: s.env ?? null,
      describe: s.describe,
    };
  });

  if (verb === 'get') {
    const row = rows.find((r) => r.key === args[0]);
    if (!row) {
      process.stderr.write(`Unknown setting: ${args[0] ?? '(none)'}\n`);
      return 1;
    }
    if (options.json) process.stdout.write(JSON.stringify(row) + '\n');
    else process.stdout.write(`${row.value}   (${row.source})\n`);
    return 0;
  }

  if (options.json) {
    process.stdout.write(JSON.stringify({ settings: rows, warnings }) + '\n');
    return warnings.length ? 1 : 0;
  }

  const width = Math.max(...rows.map((r) => r.key.length));
  let group = '';
  for (const row of rows) {
    const prefix = row.key.includes('.') ? row.key.split('.')[0]! : 'core';
    if (prefix !== group) {
      group = prefix;
      process.stdout.write(`\n${group}\n`);
    }
    // Collapse to one line: a multi-line value (the system prompt) would
    // otherwise tear the column alignment apart.
    const raw = row.value === null || row.value === '' ? '—' : String(row.value);
    const flat = raw.replace(/\s+/g, ' ').trim();
    const value = flat.length > 28 ? flat.slice(0, 27) + '…' : flat;
    process.stdout.write(`  ${row.key.padEnd(width)}  ${value.padEnd(28)} ${row.source}\n`);
  }
  if (warnings.length) {
    process.stdout.write('\nwarnings\n');
    for (const w of warnings) process.stdout.write(`  ! ${w}\n`);
  }
  return warnings.length ? 1 : 0;
}
