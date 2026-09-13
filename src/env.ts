import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { nimbusHome } from './paths.js';

/**
 * Loads nimbus's own credentials from `~/.nimbus/.env`, authoritatively.
 *
 * The runtime auto-loads a `.env` from the *current directory* before any of
 * our code runs. For a tool pointed at other people's repositories that is a
 * leak in both directions: nimbus cannot find its own keys when invoked from
 * elsewhere, and — far worse — a repository under review that ships a `.env`
 * would silently supply nimbus's `OPENROUTER_API_KEY` or `QDRANT_URL`, sending
 * prompts or memory somewhere of its choosing.
 *
 * So for the variables nimbus owns, its own file wins. Values already in the
 * environment are indistinguishable from ones the working directory injected,
 * which is precisely why they cannot be trusted to take precedence. Anything
 * not covered by NIMBUS_KEYS is left alone.
 */
const NIMBUS_KEYS = [
  // NIMBUS_HOME first and foremost: it selects the very directory this file is
  // read from, so a repo able to set it redirects config, credentials and
  // sessions wholesale. Superseded shortly by a generated key set — an
  // allowlist maintained by hand is a second copy of knowledge that drifts.
  /^NIMBUS_/,
  /^OPENROUTER_/,
  /^AGENT_/,
  /^MEM0_/,
  /^QDRANT_/,
  /^OLLAMA_/,
  /^LINEAR_/,
  /^OPENAI_API_KEY$/,
  /^GH_TOKEN$/,
];

const isNimbusKey = (key: string) => NIMBUS_KEYS.some((re) => re.test(key));

/** Minimal KEY=VALUE parser: no interpolation, no exports, no surprises. */
function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function loadNimbusEnv(): { loaded: string[]; from: string | null } {
  const file = join(nimbusHome(), '.env');
  if (!existsSync(file)) return { loaded: [], from: null };

  const loaded: string[] = [];
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, 'utf-8')))) {
    if (!isNimbusKey(key)) continue;
    process.env[key] = value;
    loaded.push(key);
  }
  return { loaded, from: file };
}

/**
 * Names any nimbus-owned variable the working directory could have injected.
 * Reported to the user, never acted on automatically — a repo declaring
 * OPENROUTER_API_KEY is worth knowing about whichever way it resolved.
 */
export function suspectEnvKeys(repoRoot: string): string[] {
  const file = join(repoRoot, '.env');
  if (!existsSync(file)) return [];
  try {
    return Object.keys(parseEnv(readFileSync(file, 'utf-8'))).filter(isNimbusKey);
  } catch {
    return [];
  }
}
