import { homedir } from 'os';
import { join, isAbsolute } from 'path';
import { mkdirSync } from 'fs';

/**
 * Everything nimbus owns lives here — never inside the repository under review.
 *
 * As a tool pointed at other people's repositories, writing sessions or config
 * into the working directory would mean leaving litter in someone else's tree
 * on every run. `NIMBUS_HOME` relocates the lot, which is also how the tests
 * keep out of the real one.
 *
 * These are functions rather than constants so the environment can change
 * between calls; resolving once at import time would freeze whatever the first
 * importer happened to see.
 */
export function nimbusHome(): string {
  const override = process.env.NIMBUS_HOME;
  if (override && isAbsolute(override)) return override;
  return join(homedir(), '.nimbus');
}

export const paths = {
  home: nimbusHome,
  /** Global settings. Per-repo overrides arrive with repo context. */
  config: () => join(nimbusHome(), 'config.json'),
  /** JSONL transcripts, one per invocation. */
  sessions: () => join(nimbusHome(), 'sessions'),
  /** Disposable checkouts of the code under review. */
  workspaces: () => join(nimbusHome(), 'workspaces'),
  /** Clones of repositories we have no local copy of. */
  repos: () => join(nimbusHome(), 'repos'),
};

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}
