#!/usr/bin/env node
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// nimbus runs against *other* people's repositories, so it must not take
// configuration from the directory it is pointed at. Node never auto-loads a
// `.env`, which is the main reason the published artifact targets node rather
// than bun: under bun the reviewed repo's `.env` is read before any of our code
// runs, and had to be suppressed with `--env-file=/dev/null` in this shebang.
// Credentials come from the environment, or from ~/.nimbus/.env. The `dev` and
// `start` scripts keep the bun flag so running from source behaves the same.
//
// Must be first: quiet.js silences a dependency's stdout banner, and only works
// if it runs before the modules below are evaluated. See src/quiet.ts.
import './quiet.js';
import { parseArgs } from 'util';

import { loadConfig, type MemoryBackendName } from './config.js';
import { describeModels, resolveModel } from './models.js';
import { runModelsCommand } from './models-cli.js';
import { runAgentWithRetry, type AgentEvent } from './agent.js';
import { initSessionDir, loadSession, saveMessage, newSessionPath, sessionId, pruneSessions } from './session.js';
import type { ChatMessage } from './agent.js';
import { isMemoryVerb, runMemoryCommand } from './memory-cli.js';
import { isSessionVerb, runSessionCommand } from './session-cli.js';
import { isContextVerb, runContextCommand } from './context-cli.js';
import { isCorrectionVerb, runCorrectionsCommand } from './corrections-cli.js';
import { FollowUp } from './corrections/index.js';
import { runFollowUpCommand } from './follow-up-cli.js';
import { isConfigVerb, runConfigCommand } from './config-cli.js';
import { runDoctor } from './doctor.js';
import { repoRootOf, resolveTarget, type Target } from './target.js';
import { runReviewCommand } from './review-cli.js';
import { runShowCommand } from './show-cli.js';
import { exitAfterFlush, exitOnClosedPipe } from './stdout.js';
import { ProgressReporter } from './progress.js';

exitOnClosedPipe();

// ── Argument parsing ────────────────────────────────────────────────
// Pre-scan argv for output mode so the catch below can format errors
// (unknown flag, bad config, etc.) according to --json / --quiet.

const argv = process.argv.slice(2);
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

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

function parseEffort(raw: string): (typeof EFFORTS)[number] {
  const level = raw.toLowerCase();
  if (!(EFFORTS as readonly string[]).includes(level)) {
    throw new Error(`--effort must be one of ${EFFORTS.join(' | ')}, got: ${raw}`);
  }
  return level as (typeof EFFORTS)[number];
}

function parseMemoryBackend(raw: string): MemoryBackendName {
  const backend = raw.toLowerCase();
  if (backend !== 'platform' && backend !== 'oss') {
    throw new Error(`--memory-backend must be "platform" or "oss", got: ${raw}`);
  }
  return backend;
}

/** A share of something: zero is meaningful, so this is not parsePositive. */
function parseShare(flag: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error(`${flag} must be between 0 and 1, got: ${raw}`);
  }
  return n;
}

/** Everything piped in, as text. Both callers want all of it or none. */
async function readAll(stream: AsyncIterable<unknown>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf-8').trim();
}

function parsePositive(flag: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${flag} must be a positive number, got: ${raw}`);
  return n;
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
      'no-promote': { type: 'boolean', default: false },
      resume: { type: 'string' },
      'no-memory': { type: 'boolean', default: false },
      user: { type: 'string', short: 'u' },
      'memory-backend': { type: 'string' },
      session: { type: 'string' },
      limit: { type: 'string' },
      keep: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      model: { type: 'string', short: 'm' },
      repo: { type: 'string' },
      base: { type: 'string' },
      head: { type: 'string' },
      uncommitted: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      stale: { type: 'boolean', default: false },
      path: { type: 'string' },
      'if-new': { type: 'boolean', default: false },
      'no-progress': { type: 'boolean', default: false },
      'max-steps': { type: 'string' },
      'max-cost': { type: 'string' },
      'coverage-floor': { type: 'string' },
      'confidence-floor': { type: 'string' },
      refute: { type: 'boolean' },
      'no-refute': { type: 'boolean', default: false },
      review: { type: 'string' },
      all: { type: 'boolean', default: false },
      fresh: { type: 'boolean', default: false },
      effort: { type: 'string' },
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
       nimbus review [--base <ref>] [--head <ref>] [--uncommitted] [--refute] [--dry-run]
       nimbus show [<review>] --json
       nimbus answer "#3 is intentional, <why>" [--review <id>] [--no-promote]
       nimbus corrections list [--all]
       nimbus corrections promote [--dry-run]
       nimbus memory <status|list|search|clear> [options]
       nimbus sessions <list|prune> [options]
       nimbus context <add|list|search|recall|remove|confirm|clear> [options]
       nimbus config <list|get|set|path> [key] [value]
       nimbus models
       nimbus doctor

Options:
  -p, --prompt <text>       Ask the read-only reviewer a question about the repository
  -j, --json                Output an NDJSON event stream instead of text
  -q, --quiet               No output; exit 0 on success, 1 on error
      --no-session          Keep no record of this run. On a prompt, that is the
                            transcript — memories are still written, without a
                            session to attribute them to. On a review, it is the
                            stored review, which later runs reconcile against
      --resume <file>       Continue a previous session (.sessions/*.jsonl)
      --repo <path>         Repository to review (default: the working directory)
      --base <ref>          Compare against this ref (default: the repo's default branch)
      --head <ref>          Review this commit rather than HEAD (not with --uncommitted)
      --uncommitted         Review the working tree, uncommitted changes included
      --dry-run             Assemble the review context and print it; no model call
      --no-progress         Silence the running commentary a review writes to stderr
  -m, --model <model>       Override the model; short names work (e.g. -m opus)
      --max-steps <n>       Maximum number of agent steps
      --max-cost <n>        Maximum cost in dollars
      --coverage-floor <n>  Share of changed files a review must open (0 disables)
      --confidence-floor <n>
                            Confidence a finding needs to be reported. What falls
                            below is shown as suppressed, not dropped (0 disables)
      --refute              Put the findings to a second call that tries to kill them.
                            Fewer false positives, roughly twice the calls
                            (config: refute)
      --no-refute           Skip that pass for this run, whatever the config says
      --fresh               Review as though this branch had never been reviewed: no
                            findings carried, no outcomes, no rulings applied
                            (config: continuation)
      --effort <level>      Reasoning depth: low | medium | high | xhigh | max
  -h, --help                Show this help message

Stored reviews:
  nimbus show prints a review a run already wrote, as the same JSON
  review --json printed: by id or path, or the last review of this branch.
  Nothing is re-run. JSON only for now, so --json is required.

Corrections:
  nimbus answer rules on findings a review printed, against their fingerprints.
  Nothing is re-reviewed and no model is called. Quote the message: a shell reads
  an unquoted #3 as the start of a comment. A later review of the same code reads
  the ruling back: the two that concede the defect stop it being reported here,
  and the two that dispute it are what a --refute pass may stand on. The two that
  dispute it also teach: the reason you give is written into what this repository
  is like, so the next review is told it before it forms a view.
      --review <id>         The review the numbers belong to (default: the last
                            review of this branch)
      --no-promote          Record the ruling and teach nothing from it — for a
                            reason true of this branch only
      --all                 For nimbus corrections list: every ruling ever made,
                            not only the ones in force on this branch
      --dry-run             For nimbus corrections promote: print what each
                            ruling would teach and write nothing (needs no
                            backend)

  incorrect      the review misread the code        (needs a reason and a citation)
  intentional    deliberate; how the repo does it   (needs a reason)
  wont-fix       a real defect, deprioritised
  out-of-scope   real, but not this change
  confirmed      the finding is right

Memory options:
  -u, --user <id>           Identity memories are stored under (default: $USER)
      --no-memory           Skip recall and capture for this run
      --memory-backend <b>  "platform" (hosted Mem0) or "oss" (self-hosted)
      --session <id>        Scope a memory command to one session
      --repo <path>         For nimbus context: which repository the claims are
                            about (default: the working directory)
      --limit <n>           Maximum items to list or search
                            For nimbus context recall, --base and --uncommitted
                            choose the change the claims are recalled against
      --stale               For nimbus context list: only claims whose cited
                            files changed since they last held
      --path <prefix>       For nimbus context list: only claims about this part
                            of the repository (relative to its root)
      --if-new              For nimbus context add: skip a claim the repository
                            already holds, and hold back one that reads closely
                            like a held claim (knowledge.similar)
  -y, --yes                 Confirm a destructive command

Session options:
      --keep <n>            Sessions to keep when pruning (default: sessionRetention)

Models:
${describeModels()}
  Any Claude model id is accepted in full. Run "nimbus models" to refresh
  this list from your Claude Code install.

Prompt sources (in priority order):
  1. --prompt flag
  2. Positional argument
  3. Piped stdin (when stdin is not a TTY)

Examples:
  nimbus "List all TypeScript files"
  echo "Summarize README.md" | nimbus
  nimbus --json -p "Search for TODO comments" | jq .
  nimbus --resume .sessions/2026-01-01T00-00-00-000Z.jsonl -p "And the tests?"
  nimbus memory status
  nimbus memory search "deployment preferences"
  nimbus memory clear --session 2026-01-01T00-00-00-000Z --yes
  nimbus sessions list --limit 10
  nimbus sessions prune --keep 50 --yes
  nimbus context list
  echo '{"kind":"convention","statement":"...","evidence":["src/a.ts"]}' | nimbus context add
  nimbus context recall --base main
  nimbus context remove 3f2a9c1e-…   (an id from context list)
  nimbus context list --stale --path apps/api --limit 30
  nimbus context add --if-new < claims.json
  nimbus show --json | jq '.findings[] | .title'
  nimbus answer "#3 is intentional, we validate at the edge src/api/dto.ts:12"
  nimbus answer "#1 is incorrect, the guard is at src/cart.ts:40"
  nimbus corrections list
  nimbus corrections promote --dry-run
`);
  process.exit(0);
}

/**
 * The configuration a command runs under, with the shared `.nimbus.json` of
 * the repository it is about — `--repo`, else the working directory — and the
 * flags applied on top. Outside a repository there is no shared file.
 */
function configFor(opts: { skipApiKey?: boolean } = {}) {
  const repoRoot = repoRootOf(values.repo);
  return applyOverrides(loadConfig({}, { ...opts, ...(repoRoot && { repoRoot }) }));
}

/** CLI flags win over config file and environment for both run and memory commands. */
function applyOverrides(config: ReturnType<typeof loadConfig>) {
  // Through resolveModel, not assigned raw: this runs after loadConfig has
  // already resolved its own layers, so a flag assigned straight through was
  // the one place a short name or a typo reached the SDK untouched.
  if (values.model) config.model = resolveModel(values.model);
  if (values.effort) config.effort = parseEffort(values.effort);
  if (values['max-steps']) config.maxSteps = parsePositive('--max-steps', values['max-steps']);
  if (values['max-cost']) config.maxCost = parsePositive('--max-cost', values['max-cost']);
  if (values.user) config.memory.userId = values.user;
  if (values['no-memory']) config.memory.enabled = false;
  if (values['memory-backend']) config.memory.backend = parseMemoryBackend(String(values['memory-backend']));
  return config;
}

// ── Memory subcommand ───────────────────────────────────────────────
// `nimbus memory <verb>` only wins when a known verb follows, so an ordinary
// prompt that happens to start with the word "memory" still runs as a prompt.

const isMemoryCommand = positionals[0] === 'memory' && isMemoryVerb(positionals[1]);
const isContextCommand = positionals[0] === 'context' && isContextVerb(positionals[1]);
const isSessionCommand = positionals[0] === 'sessions' && isSessionVerb(positionals[1]);

if (isMemoryCommand) {
  try {
    const config = configFor();
    const code = await runMemoryCommand(positionals[1] as any, positionals.slice(2), config, {
      json: Boolean(values.json),
      ...(values.limit !== undefined && { limit: parsePositive('--limit', values.limit) }),
      ...(values.session && { session: values.session }),
      yes: Boolean(values.yes),
    });
    await exitAfterFlush(code);
  } catch (err) {
    reportError(err);
  }
}

if (isContextCommand) {
  try {
    const config = configFor();
    const verb = positionals[1] as any;
    // `add` takes its claims on stdin, which is how the priming skill writes a
    // batch of them. Read only for that verb: the others are not pipelines, and
    // waiting on a TTY nobody is typing into would hang the command.
    const input = verb === 'add' && !process.stdin.isTTY ? await readAll(process.stdin) : undefined;
    const code = await runContextCommand(verb, positionals.slice(2), config, {
      json: Boolean(values.json),
      ...(values.repo && { repo: values.repo }),
      ...(values.limit !== undefined && { limit: parsePositive('--limit', values.limit) }),
      // `recall` runs the retrieval a review would run, so it takes the same
      // two flags that decide which change that is.
      ...(values.base && { base: values.base }),
      ...(values.uncommitted && { uncommitted: true }),
      // `list` narrowed for a refresh: claims about one part, or whose files
      // changed since they last held.
      ...(values.stale && { stale: true }),
      ...(values.path !== undefined && { path: String(values.path) }),
      // `add` writing only what the repository does not hold yet.
      ...(values['if-new'] && { ifNew: true }),
      yes: Boolean(values.yes),
      ...(input !== undefined && { input }),
    });
    await exitAfterFlush(code);
  } catch (err) {
    reportError(err);
  }
}

// `nimbus answer "#3 is intentional"` — a ruling on the last review, not a new
// one. Its own verb, and not a message after `review`, because which command
// runs must not depend on what the message says. Two ways that went wrong: the
// shell reads an unquoted `#3` as the start of a comment, so
// `nimbus answer #3 is intentional` becomes `nimbus answer` and refuses for
// free, where `nimbus review #3 is intentional` became a bare `nimbus review`
// and spent minutes and dollars re-reviewing the branch; and `nimbus review
// main`, which people type, was answered with a complaint about findings.
if (positionals[0] === 'answer') {
  try {
    await exitAfterFlush(
      await runFollowUpCommand(
        {
          // Joined rather than demanded as one argument, because an unquoted
          // message arrives in pieces and the grammar reads the whole sentence
          // anyway. Empty, unreadable, or naming no finding is refused by
          // FollowUp.parse: the dispatch does not keep a second, weaker copy of
          // the grammar to decide whether this is a ruling at all.
          message: positionals.slice(1).join(' '),
          ...(values.repo && { repo: values.repo }),
          ...(values.review && { review: values.review }),
          json: Boolean(values.json),
          quiet: Boolean(values.quiet),
          noPromote: Boolean(values['no-promote']),
        },
        configFor(),
      ),
    );
  } catch (err) {
    reportError(err);
  }
}

/**
 * `--refute`, `--no-refute`, or neither — and neither leaves it to the
 * `refute` setting, which is why this is not a plain boolean.
 */
function refuteChoice(): { refute?: boolean } {
  if (values.refute && values['no-refute']) throw new Error('--refute and --no-refute contradict each other. Pass one.');
  if (values.refute) return { refute: true };
  if (values['no-refute']) return { refute: false };
  return {};
}

if (positionals[0] === 'review') {
  // A message here used to be how you ruled on findings. It read well and
  // dispatched badly, and this is where both of the things people type land:
  // a ruling, and a ref that belongs to --base.
  if (positionals.length > 1) {
    reportError(
      new Error(
        `nimbus review takes no message. To rule on a finding: nimbus answer "${FollowUp.example()}".\n` +
          'To review against another ref, pass it as --base.',
      ),
    );
  }
  try {
    await exitAfterFlush(
      await runReviewCommand({
        ...(values.repo && { repo: values.repo }),
        ...(values.base && { base: values.base }),
        ...(values.head && { head: values.head }),
        ...(values.model && { model: values.model }),
        ...(values['max-steps'] !== undefined && {
          maxSteps: parsePositive('--max-steps', values['max-steps']),
        }),
        ...(values['max-cost'] !== undefined && {
          maxCost: parsePositive('--max-cost', values['max-cost']),
        }),
        ...(values.effort !== undefined && { effort: parseEffort(values.effort) }),
        ...(values['coverage-floor'] !== undefined && {
          coverageFloor: parseShare('--coverage-floor', values['coverage-floor']),
        }),
        ...(values['confidence-floor'] !== undefined && {
          confidenceFloor: parseShare('--confidence-floor', values['confidence-floor']),
        }),
        // A review reads the memory store, so the flags that point it at a
        // store reach it too — the same three applyOverrides applies elsewhere.
        ...(values.user && { user: values.user }),
        ...(values['memory-backend'] && {
          memoryBackend: parseMemoryBackend(String(values['memory-backend'])),
        }),
        noMemory: Boolean(values['no-memory']),
        ...refuteChoice(),
        fresh: Boolean(values.fresh),
        uncommitted: Boolean(values.uncommitted),
        dryRun: Boolean(values['dry-run']),
        json: Boolean(values.json),
        quiet: Boolean(values.quiet),
        noProgress: Boolean(values['no-progress']),
        noSession: Boolean(values['no-session']),
      }),
    );
  } catch (err) {
    reportError(err);
  }
}

// `nimbus show <review>` — a stored review, printed. Its own verb for the
// reason `answer` is: which command runs must not depend on what follows it,
// and before this, `nimbus show` was a prompt and called the model.
if (positionals[0] === 'show') {
  if (positionals.length > 2) {
    reportError(new Error('nimbus show takes one review: its id, or the path of its record.'));
  }
  try {
    await exitAfterFlush(
      await runShowCommand({
        ...(positionals[1] && { review: positionals[1] }),
        ...(values.repo && { repo: values.repo }),
        json: Boolean(values.json),
      }),
    );
  } catch (err) {
    reportError(err);
  }
}

if (positionals[0] === 'corrections' && isCorrectionVerb(positionals[1])) {
  try {
    await exitAfterFlush(
      await runCorrectionsCommand(positionals[1] as any, positionals.slice(2), configFor(), {
        json: Boolean(values.json),
        ...(values.repo && { repo: values.repo }),
        ...(values.all && { all: true }),
        ...(values['dry-run'] && { dryRun: true }),
        ...(values.limit !== undefined && { limit: parsePositive('--limit', values.limit) }),
      }),
    );
  } catch (err) {
    reportError(err);
  }
}

if (positionals[0] === 'models') {
  try {
    await exitAfterFlush(await runModelsCommand({ json: Boolean(values.json) }));
  } catch (err) {
    reportError(err);
  }
}

if (positionals[0] === 'doctor') {
  try {
    await exitAfterFlush(await runDoctor({ json: Boolean(values.json) }));
  } catch (err) {
    reportError(err);
  }
}

if (positionals[0] === 'config' && isConfigVerb(positionals[1])) {
  try {
    await exitAfterFlush(
      await runConfigCommand(positionals[1] as any, positionals.slice(2), {
        json: Boolean(values.json),
        ...(values.repo && { repo: values.repo }),
      }),
    );
  } catch (err) {
    reportError(err);
  }
}

if (isSessionCommand) {
  try {
    const config = configFor({ skipApiKey: true });
    const code = await runSessionCommand(positionals[1] as any, config, {
      json: Boolean(values.json),
      ...(values.limit !== undefined && { limit: parsePositive('--limit', values.limit) }),
      ...(values.keep !== undefined && { keep: parsePositive('--keep', values.keep) }),
      yes: Boolean(values.yes),
    });
    await exitAfterFlush(code);
  } catch (err) {
    reportError(err);
  }
}

// ── Resolve prompt ──────────────────────────────────────────────────

let prompt = values.prompt ?? positionals[0];

// stdin is piped — read all of it
if (!prompt && !process.stdin.isTTY) prompt = await readAll(process.stdin);

if (!prompt) {
  reportError(new Error('no prompt provided. Use --prompt, a positional arg, or pipe to stdin.'));
}

// ── Load config and apply overrides ─────────────────────────────────

let config;
// Resolved before the first model call: pointing nimbus at something that is
// not a repository should cost nothing and say so immediately.
let target: Target;
try {
  config = configFor();
  target = resolveTarget({ ...(values.repo && { repo: values.repo }) });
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

// The session id doubles as the memory run scope, so every memory written this
// run can be traced back to the transcript that produced it. Without a session
// there is no run scope: memories are still written and still recalled, they
// just lose the link back to a transcript.
const runId = sessionPath ? sessionId(sessionPath) : undefined;

if (sessionPath && config.sessionRetention > 0) {
  pruneSessions(config.sessionDir, config.sessionRetention);
}

// Emit the session up front in NDJSON mode so a caller can --resume it later.
// There is no way to learn the id otherwise.
if (values.json && sessionPath) {
  process.stdout.write(JSON.stringify({ type: 'session', id: runId, path: sessionPath }) + '\n');
}

// ── Run agent ───────────────────────────────────────────────────────

try {
  let hasEmittedText = false;
  let recalled = 0;
  let stored = 0;
  // The same running commentary a review writes. Without it a prompt run that
  // greps four times before answering is silent for half a minute, which is
  // indistinguishable from a hang — the events were already being emitted and
  // nothing in text mode printed them.
  const progress = ProgressReporter.for({
    quiet: Boolean(values.quiet),
    noProgress: Boolean(values['no-progress']),
  });
  progress?.asking(`${config.model} · ${config.effort} effort · ${target.root}`);
  // Warnings raised mid-stream would splice themselves into the middle of the
  // model's output line, so once text is flowing they wait for the end.
  const deferredWarnings: string[] = [];

  const result = await runAgentWithRetry(config, input, {
    ...(runId && { runId }),
    repoRoot: target.root,
    onEvent: (event: AgentEvent) => {
      if (event.type === 'memory_recall') recalled = event.count;
      if (event.type === 'memory_capture') stored = event.count;

      // Progress is on stderr, so it runs in NDJSON mode too — `--json | jq`
      // is unaffected and the user still sees the run happening. In text mode
      // it stops once the answer starts arriving: the run is no longer
      // searching, and a line landing mid-paragraph would splice itself into
      // what is being read. In NDJSON mode nothing is being read, so it does
      // not stop.
      if (event.type === 'tool_call' && !hasEmittedText) {
        const detail = event.args.detail;
        progress?.handle({
          type: 'tool_call',
          name: event.name,
          ...(typeof detail === 'string' && detail && { detail }),
        });
      }

      if (values.json) {
        // NDJSON mode: write every event as a JSON line (including turn_end and done)
        process.stdout.write(JSON.stringify(event) + '\n');
      } else if (!values.quiet) {
        // Text mode: stream text deltas, insert newline at turn boundaries.
        // Everything else stays off stdout so the output stays pipeable.
        if (event.type === 'text') {
          if (!hasEmittedText) progress?.settled();
          process.stdout.write(event.delta);
          hasEmittedText = true;
        } else if (event.type === 'turn_end' && hasEmittedText) {
          process.stdout.write('\n');
        } else if (event.type === 'warning') {
          if (hasEmittedText) deferredWarnings.push(event.message);
          else process.stderr.write(`Warning: ${event.message}\n`);
        }
      }
    },
  });

  // In text mode, ensure output ends with a newline
  if (!values.json && !values.quiet) {
    process.stdout.write('\n');
    for (const message of deferredWarnings) process.stderr.write(`Warning: ${message}\n`);
    if (recalled || stored) {
      process.stderr.write(`↳ memory: recalled ${recalled}, stored ${stored}\n`);
    }
  }

  if (sessionPath) saveMessage(sessionPath, { role: 'assistant', content: result.text });

  // The NDJSON stream and a long text answer both routinely exceed a pipe
  // buffer, and `nimbus --json | jq` is how this is meant to be used.
  await exitAfterFlush(0);
} catch (err: any) {
  reportError(err);
}
