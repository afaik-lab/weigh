#!/usr/bin/env bun
import { parseArgs } from 'util';
import { loadConfig } from './config.js';
import { runAgentWithRetry, type AgentEvent } from './agent.js';
import { initSessionDir, loadSession, saveMessage, newSessionPath } from './session.js';
import type { ChatMessage } from './agent.js';

// ── Argument parsing ────────────────────────────────────────────────
// Pre-scan argv for output mode so the catch below can format errors
// (unknown flag, bad config, etc.) according to --json / --quiet.

const argv = Bun.argv.slice(2);
const preMode: 'text' | 'json' | 'quiet' =
  argv.includes('--json') || argv.includes('-j')
    ? 'json'
    : argv.includes('--quiet') || argv.includes('-q')
      ? 'quiet'
      : 'text';

function reportError(err: any): never {
  const message = err?.message ?? String(err);
  if (preMode === 'json') process.stdout.write(JSON.stringify({ type: 'error', message }) + '\n');
  else if (preMode !== 'quiet') process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}

let values: Record<string, any>;
let positionals: string[];
try {
  const parsed = parseArgs({
    args: argv,
    options: {
      prompt: { type: 'string', short: 'p' },
      json: { type: 'boolean', short: 'j', default: false },
      quiet: { type: 'boolean', short: 'q', default: false },
      'no-session': { type: 'boolean', default: false },
      resume: { type: 'string' },
      model: { type: 'string', short: 'm' },
      'max-steps': { type: 'string' },
      'max-cost': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  values = parsed.values;
  positionals = parsed.positionals;
} catch (err) {
  reportError(err);
}

// ── Help ────────────────────────────────────────────────────────────

if (values.help) {
  console.log(`Usage: nimbus [options] [prompt]

Options:
  -p, --prompt <text>    Prompt to send to the agent
  -j, --json             Output an NDJSON event stream instead of text
  -q, --quiet            No output; exit 0 on success, 1 on error
      --no-session       Disable session persistence for this run
      --resume <file>    Continue a previous session (.sessions/*.jsonl)
  -m, --model <model>    Override the model (e.g. anthropic/claude-sonnet-4.6)
      --max-steps <n>    Maximum number of agent steps
      --max-cost <n>     Maximum cost in dollars
  -h, --help             Show this help message

Prompt sources (in priority order):
  1. --prompt flag
  2. Positional argument
  3. Piped stdin (when stdin is not a TTY)

Examples:
  nimbus "List all TypeScript files"
  nimbus --prompt "What is 2+2?"
  echo "Summarize README.md" | nimbus
  nimbus --json -p "Search for TODO comments" | jq .
  nimbus --resume .sessions/2026-01-01T00-00-00-000Z.jsonl -p "And the tests?"
`);
  process.exit(0);
}

// ── Resolve prompt ──────────────────────────────────────────────────

let prompt = values.prompt ?? positionals[0];

if (!prompt && !process.stdin.isTTY) {
  // stdin is piped — read all of it
  prompt = (await Bun.stdin.text()).trim();
}

if (!prompt) {
  reportError(new Error('no prompt provided. Use --prompt, a positional arg, or pipe to stdin.'));
}

// ── Load config and apply overrides ─────────────────────────────────

let config;
try {
  config = loadConfig();
  if (values.model) config.model = values.model;
  if (values['max-steps']) {
    const n = Number(values['max-steps']);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--max-steps must be a positive number, got: ${values['max-steps']}`);
    config.maxSteps = n;
  }
  if (values['max-cost']) {
    const n = Number(values['max-cost']);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--max-cost must be a positive number, got: ${values['max-cost']}`);
    config.maxCost = n;
  }
} catch (err) {
  reportError(err);
}

// ── Session setup ───────────────────────────────────────────────────

const sessionEnabled = config.sessionEnabled && !values['no-session'];
let sessionPath: string | undefined;
// A resumed session replays its history as the model input; a fresh run
// sends the bare prompt.
let input: string | ChatMessage[] = prompt;

if (sessionEnabled) {
  initSessionDir(config.sessionDir);
  sessionPath = values.resume ?? newSessionPath(config.sessionDir);
  if (values.resume) {
    const history = (await loadSession(sessionPath!)) as ChatMessage[];
    input = [...history, { role: 'user', content: prompt }];
  }
  saveMessage(sessionPath!, { role: 'user', content: prompt });
}

// ── Run agent ───────────────────────────────────────────────────────

try {
  let hasEmittedText = false;
  const result = await runAgentWithRetry(config, input, {
    onEvent: (event: AgentEvent) => {
      if (values.json) {
        // NDJSON mode: write every event as a JSON line (including turn_end and done)
        process.stdout.write(JSON.stringify(event) + '\n');
      } else if (!values.quiet) {
        // Text mode: stream text deltas, insert newline at turn boundaries
        if (event.type === 'text') {
          process.stdout.write(event.delta);
          hasEmittedText = true;
        } else if (event.type === 'turn_end' && hasEmittedText) {
          process.stdout.write('\n');
        }
      }
    },
  });

  // In text mode, ensure output ends with a newline
  if (!values.json && !values.quiet) process.stdout.write('\n');

  if (sessionPath) saveMessage(sessionPath, { role: 'assistant', content: result.text });

  process.exit(0);
} catch (err: any) {
  reportError(err);
}
