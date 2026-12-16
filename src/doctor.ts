// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { existsSync } from 'fs';
import { spawnSync } from 'child_process';
import { loadConfigDetailed } from './config.js';
import { repoRootOf } from './target.js';
import { ModelCatalogue, isStale } from './models.js';
import { paths, ensureDir } from './paths.js';
import { UNKNOWN_VERSION, VERSION } from './version.js';
import { writeOut } from './stdout.js';

type Status = 'ok' | 'warn' | 'fail';
export interface Check {
  name: string;
  status: Status;
  detail: string;
  fix?: string;
}

const MARK: Record<Status, string> = { ok: '✓', warn: '!', fail: '✗' };

async function reachable(url: string, timeoutMs = 2500): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

async function sh(cmd: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const proc = spawnSync(cmd[0]!, cmd.slice(1), { encoding: 'utf-8' });
    return { ok: proc.status === 0, out: (proc.stdout ?? '').trim() };
  } catch {
    return { ok: false, out: '' };
  }
}

/**
 * The check a skill reads first. A version that could not be read cannot be
 * compared against the one a skill was written for, so it fails rather than
 * passing an install the skill has no way to judge.
 */
export function versionCheck(version: string): Check {
  return version === UNKNOWN_VERSION
    ? { name: 'weigh', status: 'fail', detail: 'version unknown — package.json could not be read',
        fix: 'reinstall Weigh: npm install -g @afaik-lab/weigh' }
    : { name: 'weigh', status: 'ok', detail: version };
}

/**
 * Whether prompt runs on the self-hosted backend can remember what they learn.
 *
 * A warning, not a failure: without the key, reviews, claims and rulings all
 * work, and only capture after a prompt run fails. But it fails on every run,
 * so the warning belongs here rather than as the first sign of it.
 */
export function captureCheck(memory: { autoCapture: boolean; oss: { openRouterApiKey: string } }): Check | undefined {
  if (!memory.autoCapture) return undefined;
  return memory.oss.openRouterApiKey
    ? { name: 'capture', status: 'ok', detail: 'OpenRouter key present' }
    : { name: 'capture', status: 'warn', detail: 'no OPENROUTER_API_KEY: prompt runs will not remember facts',
        fix: 'set OPENROUTER_API_KEY, or weigh config set memory.autoCapture false' };
}

/**
 * `weigh doctor` — turns "it doesn't work" into a list of things to fix.
 *
 * For a distributed tool this is the difference between a user diagnosing their
 * own setup and filing an issue. Every check names the fix, and nothing here
 * prints a secret: presence and provenance only.
 */
export async function runDoctor(options: { json: boolean }): Promise<number> {
  // First, because it is the one a caller acts on before reading the rest:
  // the plugin's skills compare it against the version they were written for.
  const checks: Check[] = [versionCheck(VERSION)];

  // ── Config ────────────────────────────────────────────────────────
  // With the shared file of the repository it is run in, so a bad key there is
  // reported here rather than first met by a review.
  const repoRoot = repoRootOf();
  const { config, warnings, provenance } = loadConfigDetailed({}, { skipApiKey: true, ...(repoRoot && { repoRoot }) });
  checks.push(
    warnings.length
      ? { name: 'config', status: 'warn', detail: `${warnings.length} warning(s): ${warnings[0]}`,
          fix: 'weigh config list' }
      : { name: 'config', status: 'ok', detail: existsSync(paths.config()) ? paths.config() : 'defaults only' },
  );

  // ── Writable state ────────────────────────────────────────────────
  try {
    ensureDir(paths.sessions());
    ensureDir(paths.workspaces());
    checks.push({ name: 'paths', status: 'ok', detail: `${paths.home()} · cache ${paths.cache()}` });
  } catch (err: any) {
    checks.push({ name: 'paths', status: 'fail', detail: err.message, fix: 'set WEIGH_HOME to a writable directory' });
  }

  // ── Model access ──────────────────────────────────────────────────
  // There are two ways to be authenticated and only one of them is visible
  // from here. A key can be checked; a Claude Code subscription login lives in
  // the binary's own credential store, so the check is whether the binary is
  // there and reports itself logged in — not whether we can see a secret.
  if (config.apiKey) {
    checks.push({
      name: 'auth',
      status: 'ok',
      detail: `ANTHROPIC_API_KEY set (from ${provenance.get('apiKey')})`,
    });
  } else {
    // `--version` proves the binary is there, not that it holds a live login —
    // that lives in a credential store this has no business reading. A run is
    // still the only thing that settles it, so this says what it checked.
    const claude = await sh(['claude', '--version']);
    checks.push(
      claude.ok
        ? { name: 'auth', status: 'ok', detail: `no key — deferring to Claude Code (${claude.out})` }
        : {
            name: 'auth',
            status: 'fail',
            detail: 'no API key and no Claude Code binary',
            fix: `install Claude Code and sign in, or add ANTHROPIC_API_KEY to ${paths.envFile()}`,
          },
    );
  }

  // ── Model catalogue ───────────────────────────────────────────────
  // Reported because a stale one is invisible otherwise: short names keep
  // resolving, just to whatever was current when the cache was written.
  const catalogue = ModelCatalogue.load();
  const days = catalogue.ageMs() === undefined ? undefined : Math.floor(catalogue.ageMs()! / 86_400_000);
  checks.push(
    catalogue.empty
      ? { name: 'models', status: 'warn', detail: 'never fetched — short names resolve from the built-in list',
          fix: 'weigh models' }
      : isStale(catalogue)
        ? { name: 'models', status: 'warn', detail: `${catalogue.rows.length} model(s), last fetched ${days}d ago`,
            fix: 'weigh models' }
        : { name: 'models', status: 'ok', detail: `${catalogue.rows.length} model(s) · ${config.model}` },
  );

  // ── Memory ────────────────────────────────────────────────────────
  if (!config.memory.enabled) {
    checks.push({ name: 'memory', status: 'warn', detail: 'disabled', fix: 'unset WEIGH_MEMORY=0 to enable' });
  } else if (config.memory.backend === 'platform') {
    checks.push(
      config.memory.platform.apiKey
        ? { name: 'memory', status: 'ok', detail: 'hosted Mem0, key present' }
        : { name: 'memory', status: 'fail', detail: 'platform backend without MEM0_API_KEY',
            fix: 'set MEM0_API_KEY, or WEIGH_MEMORY_BACKEND=oss' },
    );
  } else {
    const { qdrantUrl, ollamaUrl, embeddingProvider, embeddingModel } = config.memory.oss;
    checks.push(
      (await reachable(`${qdrantUrl}/readyz`))
        ? { name: 'qdrant', status: 'ok', detail: qdrantUrl }
        : { name: 'qdrant', status: 'fail', detail: `unreachable at ${qdrantUrl}`,
            fix: 'weigh memory compose | docker compose -f - up -d qdrant' },
    );
    if (embeddingProvider === 'ollama') {
      const up = await reachable(`${ollamaUrl}/api/tags`);
      let hasModel = false;
      if (up) {
        const tags = await fetch(`${ollamaUrl}/api/tags`).then((r) => r.json()).catch(() => null);
        hasModel = Boolean(tags?.models?.some((m: any) => m.name?.startsWith(embeddingModel)));
      }
      checks.push(
        !up
          ? { name: 'ollama', status: 'fail', detail: `unreachable at ${ollamaUrl}`, fix: 'weigh memory compose | docker compose -f - up -d ollama' }
          : hasModel
            ? { name: 'ollama', status: 'ok', detail: `${ollamaUrl} · ${embeddingModel}` }
            : { name: 'ollama', status: 'warn', detail: `${embeddingModel} not pulled`,
                fix: `ollama pull ${embeddingModel}` },
      );
    } else if (!config.memory.oss.openAiApiKey) {
      checks.push({ name: 'embedder', status: 'fail', detail: 'openai embedder without OPENAI_API_KEY',
        fix: 'set OPENAI_API_KEY, or WEIGH_EMBEDDER=ollama' });
    }
    const capture = captureCheck(config.memory);
    if (capture) checks.push(capture);
  }

  // ── GitHub ────────────────────────────────────────────────────────
  if (process.env.GH_TOKEN) {
    checks.push({ name: 'github', status: 'ok', detail: 'GH_TOKEN set' });
  } else {
    const gh = await sh(['gh', 'auth', 'status']);
    const accounts = [...gh.out.matchAll(/account (\S+)/g)].map((m) => m[1]);
    checks.push(
      !gh.ok
        ? { name: 'github', status: 'warn', detail: 'gh not authenticated', fix: 'gh auth login, or set GH_TOKEN' }
        : { name: 'github', status: 'ok', detail: `gh accounts: ${accounts.join(', ') || 'one'}` },
    );
  }

  // ── git ───────────────────────────────────────────────────────────
  const git = await sh(['git', '--version']);
  checks.push(
    git.ok
      ? { name: 'git', status: 'ok', detail: git.out }
      : { name: 'git', status: 'fail', detail: 'git not found', fix: 'install git' },
  );

  // ── Linear ────────────────────────────────────────────────────────
  checks.push(
    config.linear?.apiKey
      ? { name: 'linear', status: 'ok', detail: 'key present' }
      : { name: 'linear', status: 'warn', detail: 'no key — spec assessment will be skipped',
          fix: 'set LINEAR_API_KEY (read scope)' },
  );

  if (options.json) {
    await writeOut(JSON.stringify({ version: VERSION, checks }) + '\n');
  } else {
    const width = Math.max(...checks.map((c) => c.name.length));
    const lines = checks.flatMap((c) => [
      `${MARK[c.status]} ${c.name.padEnd(width)}  ${c.detail}`,
      ...(c.fix && c.status !== 'ok' ? [`${' '.repeat(width + 4)}→ ${c.fix}`] : []),
    ]);
    const failed = checks.filter((c) => c.status === 'fail').length;
    await writeOut([...lines, '', `${checks.length - failed}/${checks.length} checks passed`, ''].join('\n'));
  }

  return checks.some((c) => c.status === 'fail') ? 1 : 0;
}
