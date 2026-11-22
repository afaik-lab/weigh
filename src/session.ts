// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { appendFileSync, mkdirSync, readdirSync, existsSync, statSync, unlinkSync } from 'fs';
import { readFile } from 'fs/promises';
import { basename, join } from 'path';

type Message = { role: string; content: string; [key: string]: unknown };

interface SessionEntry {
  timestamp: string;
  message: Message;
}

export function initSessionDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

export function saveMessage(sessionPath: string, message: Message): void {
  const entry: SessionEntry = {
    timestamp: new Date().toISOString(),
    message,
  };
  appendFileSync(sessionPath, JSON.stringify(entry) + '\n');
}

export async function loadSession(sessionPath: string): Promise<Message[]> {
  if (!existsSync(sessionPath)) return [];

  const text = await readFile(sessionPath, 'utf-8');
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        const entry: SessionEntry = JSON.parse(line);
        return entry.message;
      } catch {
        return null;
      }
    })
    .filter((m): m is Message => m !== null);
}

/** Session filenames, oldest first — the ISO-timestamp names sort chronologically. */
export function listSessions(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .sort();
}

export interface SessionSummary {
  id: string;
  path: string;
  bytes: number;
  modified: string;
  /** Opening user message, for recognising a session at a glance. */
  preview: string;
}

export async function summarizeSessions(dir: string): Promise<SessionSummary[]> {
  const summaries: SessionSummary[] = [];
  for (const file of listSessions(dir)) {
    const path = join(dir, file);
    let preview = '';
    try {
      const first = (await readFile(path, 'utf-8')).split('\n').find(Boolean);
      if (first) preview = String(JSON.parse(first)?.message?.content ?? '').replace(/\s+/g, ' ').trim();
    } catch {
      preview = '(unreadable)';
    }
    const stat = statSync(path);
    summaries.push({
      id: sessionId(path),
      path,
      bytes: stat.size,
      modified: stat.mtime.toISOString(),
      preview: preview.length > 80 ? preview.slice(0, 80) + '…' : preview,
    });
  }
  // Newest first: that is the order anyone scanning for "the last run" wants.
  return summaries.reverse();
}

/**
 * Delete all but the newest `keep` sessions. Returns the ids removed.
 *
 * Transcripts are the only local record of a run, so this never runs on its own
 * — either `sessionRetention` is configured, or `nimbus sessions prune --yes`.
 * A non-positive `keep` is treated as "unlimited" and removes nothing, so a
 * misread config can't wipe the directory.
 */
export function pruneSessions(dir: string, keep: number): string[] {
  if (!Number.isFinite(keep) || keep <= 0) return [];
  const files = listSessions(dir);
  const doomed = files.slice(0, Math.max(0, files.length - keep));
  const removed: string[] = [];
  for (const file of doomed) {
    try {
      unlinkSync(join(dir, file));
      removed.push(basename(file, '.jsonl'));
    } catch {
      // A file already gone, or held open elsewhere, is not worth failing a run over.
    }
  }
  return removed;
}

/**
 * The session's stable id. Doubles as the memory run scope, so a memory can be
 * traced back to the transcript that produced it.
 */
export function sessionId(sessionPath: string): string {
  return basename(sessionPath, '.jsonl');
}

export function newSessionPath(dir: string): string {
  const id = new Date().toISOString().replace(/[:.]/g, '-');
  return join(dir, `${id}.jsonl`);
}
