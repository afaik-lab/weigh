# nimbus

A headless agent built on the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk), with
long-term memory via [Mem0](https://mem0.ai). No TUI, no readline — input in, result out. Usable as
a CLI, or imported as a library.

Ships as an npm package and runs on **node 22+**. Developed with bun.

## Setup

```bash
npx nimbus doctor          # or bunx nimbus — says what is still missing
```

There are two ways to be authenticated, and nimbus needs neither of them written down:

```bash
claude setup-token              # a Claude subscription — no key, no per-token bill
export ANTHROPIC_API_KEY=sk-ant-...   # or a key, from platform.claude.com
```

The SDK calls Claude through the Claude Code binary, which resolves a login of its own. If you
already use Claude Code, nimbus is already authenticated. Anything you do want persisted goes in
`~/.nimbus/.env` (see [`.env.example`](.env.example)).

> **On redistributing this.** Authenticating with your own subscription for your own work is the
> intended use. Shipping nimbus so *other people* run it against *their* claude.ai subscriptions is
> not: Anthropic requires prior approval for third-party products that offer claude.ai login. The
> published package therefore documents the API key first and treats subscription auth as the
> development path.

Working on nimbus itself:

```bash
bun install
bun run dev        # run from source
bun test
bun run build      # emit dist/ — what npm publishes
```

nimbus runs against *other* people's repositories, so it never reads a `.env` from the
directory it is pointed at — including this one. Exporting the variables yourself works
too, and is what CI does.

For long-term memory, pick a backend — see [Memory](#memory). The fastest path:

```bash
echo 'MEM0_API_KEY=m0-...' >> ~/.nimbus/.env   # hosted Mem0, nothing else to run
```

## CLI

```bash
nimbus "What's in this repo?"                 # positional prompt
nimbus --prompt "List every TODO"             # flag
echo "Summarize README.md" | nimbus           # piped stdin
nimbus --json "Find dead code" | jq .         # NDJSON event stream
nimbus --quiet "Fix the lint errors" && echo ok   # exit code only
nimbus -m claude-opus-5 --max-cost 0.25 -p "Review src/agent.ts"
nimbus --resume .sessions/<file>.jsonl -p "And the tests?"
nimbus --repo ~/code/other-project "What changed on this branch?"

nimbus review --base main                    # review the branch
nimbus review --base main --dry-run          # what a review would be handed
nimbus review --base main --dry-run --json | jq .estimate
```

`nimbus review` assembles the context a review runs on — repository profile, the full list
of changed files, and as much of the diff as fits a budget — and `--dry-run` prints it
without calling a model, so the size of the job is visible before it is run.

### Models

```bash
nimbus models          # what this install can actually run, fetched live
nimbus review -m opus  # short names work
```

Names resolve against the **Claude Code install**, not a list baked into nimbus. That
matters for one reason: a static table makes `opus` keep meaning the Opus that existed
when the table was written — silently, long after a newer one ships. The catalogue is
cached at `~/.nimbus/cache/models.json` and refreshed in the background by any run that
was already spawning a subprocess, so it costs nothing and tracks releases on its own.
`nimbus doctor` reports its age.

Two kinds of short name, and the difference is deliberate:

| You type | Means | Resolves |
|---|---|---|
| `opus`, `sonnet`, `haiku` | "the one you have" | via the catalogue — **floats** to the current model |
| `opus-5`, `sonnet-5` | that version | pinned, forever |

Anything that reads as a Claude model id is passed through untouched, including
provider-prefixed ones — `anthropic.claude-opus-5` on Bedrock,
`claude-opus-4-5@20251101` on Vertex. The catalogue is a *picker*, not a whitelist:
`claude-opus-5` runs fine while appearing nowhere in it, so nimbus never refuses a model
on its say-so. A name that matches nothing and looks nothing like a model id is a typo,
and fails before a subprocess starts, with the list.

### Reasoning depth

`--effort` (or `NIMBUS_EFFORT`) sets how hard the model thinks before answering:
`low`, `medium`, `high`, `xhigh`, `max`. The default is `high`.

Review is the case effort exists for — the work is judging whether code is correct, which
is reasoning rather than retrieval, and the failure it guards against is a confident
finding about code half-understood. Lower it for smoke tests, raise it when a diff is
subtle enough that being wrong costs more than the tokens. The footer reports the level
beside the model, since neither a cost nor a depth of reading means much without it.

### When a run hits a ceiling

`--max-cost` and `--max-steps` are backstops, and a run that reaches one has still done
work: it read files, spent tokens, and may have found things. That is all reported.

```
INCOMPLETE  nothing reported

This review did not finish: it reached the ceiling of $0.02. Raise --max-cost to
let it run longer. It opened 1 of 13 changed files and reported nothing before
it stopped. Treat the absence of findings as unknown, not as approval.

stopped    it reached the ceiling of $0.02. Raise --max-cost to let it run longer.
reported   via nothing — the run stopped before it reported
```

The verdict is `INCOMPLETE`, never `APPROVE`. An approval asserts that nothing else is
wrong, and a run that stopped early has not established that — findings it did reach are
still reported, since they are true whatever stopped the run. In `--json` the verdict
carries `complete: false` and **no `level` field**, so a consumer gating on
`verdict.level === 'approve'` fails closed rather than open; `floor` holds what the
findings support. The exit code is `1`.

| Exit code | Meaning |
|---|---|
| 0 | The review ran to the end |
| 1 | It stopped early, or failed |

### The coverage floor

A review that reports on code it never opened is a guess, and nothing in the model's
incentives stops it: left alone, a measured run read 4 files of a 55-file diff and filled
in the schema. So a run that has not opened `NIMBUS_COVERAGE_FLOOR` of the changed files
is refused when it tries to report, told which files it skipped, and sent back. It is
refused at most twice — a run that ignores two nudges spends the budget that should have
paid for the review, so the third attempt is allowed through and the footer says it was
sent back.

The floor counts only files a run can fairly be held to: deleted files have nothing to
open, binaries nothing to read, and lockfiles are not what anyone means by looking at the
change. Reported coverage still counts every changed file — that number is meant to be
honest about the diff, not flattering about the run.

```
[0:22]  report
[0:22]  back   read 0 of 5 — sending it back
[0:24]  read   .env.example
...
coverage   read 5 of 5 changed files
reported   via the review schema · sent back once for coverage
```

`--repo` names the repository to review; without it, nimbus resolves the one containing
the working directory (a subdirectory resolves to its root, and a linked worktree to that
worktree). Every tool is rooted there and confined to it: paths the model asks for are
relative to the repository, and traversal, absolute paths, and symlinks pointing out of
the tree are refused. The model is acting on the contents of someone else's branch, so
that last one matters — a committed symlink would otherwise be a working way to read
files from the machine running the review.

Run it in-place with `bun run src/cli.ts …` if you'd rather not use the linked binary.

> **`nimbus: command not found`?** `bun link` puts the binary in `~/.bun/bin`, which is
> only added to `PATH` by bun's own installer — a Homebrew bun leaves it out, so `bun`
> works and `nimbus` does not. Add it:
>
> ```bash
> echo 'export PATH="$HOME/.bun/bin:$PATH"' >> ~/.zshrc && exec zsh
> ```
>
> If it is on `PATH` and still fails with *permission denied*, the link is fine and the
> target lost its executable bit — `bun run build` sets it, `tsc` alone does not.

| Exit code | Meaning |
|---|---|
| 0 | Success |
| 1 | Agent, API, or usage error |

## Library

```typescript
import { loadConfig, runAgent } from 'nimbus';

const config = loadConfig({ maxSteps: 10, maxCost: 0.5 });

const { text, usage, durationMs } = await runAgent(config, 'What is in this repo?', {
  onEvent: (event) => {
    if (event.type === 'tool_call') console.error(`→ ${event.name}`);
  },
  signal: AbortSignal.timeout(60_000),
});
```

`runAgentWithRetry` wraps `runAgent` with exponential backoff on 429/5xx — but only retries while no tool has executed yet, so a mutating run is never replayed.

## Sessions

Every run appends a verbatim transcript to `.sessions/<timestamp>.jsonl` — one JSON object per
message. This is separate from memory and serves a different purpose:

| | Session JSONL | Memory (Mem0) |
|---|---|---|
| Holds | the verbatim exchange | distilled durable facts |
| Scope | one run | every run, forever |
| Lives | local disk, gitignored | Qdrant or Mem0 Platform |
| Feeds | `--resume` | automatic recall |

The two are linked: the session id becomes the memory `runId`, so every memory can be traced
back to the transcript that produced it (`nimbus memory list --session <id>`).

```bash
nimbus sessions list --limit 10        # newest first, with a preview of each opening prompt
nimbus sessions prune --keep 50 --yes  # delete all but the newest 50
nimbus --resume .sessions/<id>.jsonl -p "and the tests?"
nimbus --no-session "one-off"          # write no transcript for this run
```

Transcripts accumulate indefinitely unless you set a retention:

```bash
export NIMBUS_SESSION_RETENTION=200     # keep the newest 200, pruned on each run
```

`0` (the default) keeps everything — silently deleting the only local record of a run is
something to opt into, not inherit. `nimbus sessions prune` likewise refuses to act without
`--keep` (or a configured retention) *and* `--yes`.

> **`--no-session` has a memory side effect.** With no transcript there is no session id, so
> memories from that run are still written and still recalled, but carry no `runId` — they
> cannot be traced back to a conversation, and `memory list --session` will never surface them.
> Use `NIMBUS_MEMORY=0` if what you actually want is to skip memory.

In `--json` mode the first line announces the session, which is otherwise unknowable from the
outside:

```json
{"type":"session","id":"2026-09-12T13-46-26-039Z","path":".sessions/2026-09-12T13-46-26-039Z.jsonl"}
```

## Memory

The agent remembers across sessions. Before each run the most relevant memories for the
current user are searched and injected into the system prompt; after each run the exchange is
handed to Mem0, which extracts whatever durable facts it contains. Both happen around the run;
the model is not given tools to search or write memory itself.

Memories are keyed on three axes:

| Axis | What it is | Why |
|---|---|---|
| `userId` | who the agent works for (default `$USER`) | the long-term axis — crosses every session |
| `agentId` | which agent wrote it (default `nimbus`) | several agents can share a user without bleeding into each other |
| `runId` | the session id, matching the `.sessions/*.jsonl` filename | every memory traces back to the transcript that produced it |

Memory never takes a run down. A backend that is unreachable or unconfigured warns once on
stderr and the agent carries on without it.

```bash
nimbus memory status                      # backend, identity, settings
nimbus memory list --limit 20             # everything remembered about you
nimbus memory list --session <id>         # just what one session produced
nimbus memory search "deploy preferences"
nimbus memory clear --session <id> --yes  # --yes is required; this is irreversible
nimbus --no-memory "one-off question"     # skip recall and capture for a run
nimbus --user alice "..."                 # act for a different identity
```

### Backends

Both implement the same `MemoryStore` interface, so nothing above changes when you switch.
The backend is auto-detected — hosted when `MEM0_API_KEY` is set, self-hosted otherwise — and
`NIMBUS_MEMORY_BACKEND` or `--memory-backend` overrides that.

**`platform` — hosted Mem0.** One key, no infrastructure. Conversation content is sent to
api.mem0.ai for extraction and storage.

```bash
export MEM0_API_KEY=m0-...      # https://app.mem0.ai
```

**`oss` — self-hosted.** Vectors live in a Qdrant you run, embeddings run in a local Ollama, and
only fact extraction leaves the machine — through OpenRouter, which is the one thing in nimbus that
still uses `OPENROUTER_API_KEY`. The agent itself no longer does.

```bash
docker compose up -d            # Qdrant + Ollama, nomic-embed-text pre-pulled
```

That is the whole setup — the backend is already the default when `MEM0_API_KEY` is unset.
Roughly 5 GB of disk, almost all of it the Ollama image; the model itself is 274 MB.

| Piece | Disk | Notes |
|---|---|---|
| `qdrant/qdrant` | 74 MB | vectors, persisted in the `qdrant-data` volume |
| `ollama/ollama` | 2.8 GB (arm64) | mostly bundled GPU runtimes |
| `nomic-embed-text` | 274 MB | 768 dims, 8k context |

Docker on macOS cannot reach the Metal GPU, so the container runs CPU-only. For embeddings that
is fine — single forward passes over a 137M-parameter model. If you would rather use the native
Ollama app (smaller, GPU-accelerated), point the agent at it and skip the container:
`OLLAMA_URL=http://localhost:11434`.

To use OpenAI embeddings instead:

```bash
export NIMBUS_EMBEDDER=openai OPENAI_API_KEY=sk-...
```

Each provider brings its own model and dimensions (`nomic-embed-text`/768, `text-embedding-3-small`/1536);
override either with `NIMBUS_EMBEDDING_MODEL` / `NIMBUS_EMBEDDING_DIMS`. **Dimensions must match the
model.** Qdrant fixes vector size when it creates a collection, so changing embedding model means
a new `collectionName` or a dropped collection — not a config tweak.

> **Bun notes.** Three dependency quirks are worked around here, each of which fails quietly
> rather than loudly:
>
> - mem0's default `memory` vector store and `sqlite` history store both load `better-sqlite3`,
>   a native module Bun cannot open — hence Qdrant plus an in-process history store.
> - `@qdrant/js-client-rest` is pinned to exactly `1.18.0`. 1.19 dropped the `.search()` method
>   mem0 calls, which breaks recall while leaving writes working.
> - A transitive dependency calls dotenv's `config()` at import time, and dotenv 17 prints a
>   banner to **stdout**, corrupting `--json` output. `src/quiet.ts` sets `DOTENV_CONFIG_QUIET`
>   before those modules load; import it first if you embed the library rather than the CLI.

## Configuration

Three layers, last wins:

```
defaults  <  ~/.nimbus/config.json  <  environment        ( --flags override, explicitly )
```

`~/.nimbus/.env` is not a fourth layer — it is how you persist environment variables
locally, so a value already exported wins over it and CI needs no such file at all.

Nothing inside the repository under review takes part. A reviewed repo can tell the
reviewer things — what to ignore, which conventions it holds — but as input the
reviewer weighs, never as settings that reconfigure the tool. Its `.env` is not read —
node does not auto-load one, which is the main reason the published artifact targets
node rather than bun. Running from source with `bun` would read it, so the `dev` and
`start` scripts pass `--env-file=/dev/null`.

```
nimbus config list     every setting, its value, and which layer set it
nimbus config path     where config, credentials, sessions and cache live
nimbus doctor          checks credentials, Qdrant, Ollama, gh and git, with fixes
```

| Env var | Default |
|---|---|
| `ANTHROPIC_API_KEY` | *(optional — falls back to the Claude Code login)* |
| `NIMBUS_MODEL` | `claude-sonnet-5` |
| `NIMBUS_MAX_STEPS` | `60` |
| `NIMBUS_MAX_COST` | `1.0` |
| `NIMBUS_EFFORT` | `high` — `low`, `medium`, `high`, `xhigh`, `max` |
| `NIMBUS_COVERAGE_FLOOR` | `0.6` — share of readable changed files a review must open; `0` disables |
| `NIMBUS_SESSIONS` | `1` — set `0` to stop writing transcripts |
| `NIMBUS_SESSION_DIR` | `~/.nimbus/sessions` |
| `NIMBUS_SESSION_RETENTION` | `0` — keep every transcript |
| `NIMBUS_MEMORY` | `1` — set `0` to disable memory |
| `NIMBUS_MEMORY_BACKEND` | auto (`platform` when `MEM0_API_KEY` is set, else `oss`) |
| `MEM0_API_KEY` | *(hosted backend)* |
| `NIMBUS_USER_ID` | `$USER` |
| `NIMBUS_AGENT_ID` | `nimbus` |
| `NIMBUS_MEMORY_TOP_K` | `8` |
| `QDRANT_URL` | `http://localhost:6333` *(oss backend)* |
| `OPENAI_API_KEY` | *(oss backend — embeddings only)* |
| `OPENROUTER_API_KEY` | *(oss backend — Mem0 fact extraction only)* |
| `GH_TOKEN` | *(falls back to the `gh` CLI keyring)* |
| `LINEAR_API_KEY` | *(spec assessment is skipped without it)* |
| `NIMBUS_HOME` | `~/.nimbus` — config, credentials, sessions |
| `NIMBUS_CACHE_DIR` | `~/.nimbus/cache` — worktrees, clones, model catalogue; safe to delete |

## Layout

```
src/
  cli.ts          CLI entry point (shebang + bin target)
  index.ts        library entry point
  agent.ts        core runner — recall, streaming, events, capture, retry
  target.ts       resolves the repository under review (--repo, else cwd)
  workspace.ts    where its code is read from — detached worktree, or in place
  diff.ts         base resolution, three-dot diff, hunks mapped to head lines
  profile.ts      what kind of repository this is, read from files on disk
  context.ts      the bundle a review is handed, and how it renders
  findings.ts     what a review returns, and how a finding identifies itself
  reviewer.ts     the review loop, coverage accounting, reading the answer
  harness.ts      the SDK options every run shares — and the isolation in them
  review-cli.ts   `nimbus review`
  render.ts       how a finished review reads on a terminal
  progress.ts     what the run is doing, while it does it, on stderr
  stdout.ts       writes that survive a pipe
  paths.ts        where config, credentials, sessions and cache live
  config.ts       layering, credentials, derived defaults
  settings.ts     the settings table every other part is derived from
  config-cli.ts   `nimbus config <verb>`
  doctor.ts       `nimbus doctor`
  session.ts      JSONL conversation log, summaries, pruning
  models.ts       the model catalogue, cached from the Claude Code install
  models-cli.ts   `nimbus models`
  memory-cli.ts   `nimbus memory <verb>`
  session-cli.ts  `nimbus sessions <verb>`
  quiet.ts        silences a dependency banner that corrupts stdout
  memory/
    types.ts      backend-neutral MemoryStore contract
    platform.ts   hosted Mem0 adapter
    oss.ts        self-hosted adapter (Qdrant)
    index.ts      factory, recall/capture helpers, null store
  tools/          which SDK tools exist, and where they may point.
                  index.ts names the allow and deny lists, and holds the
                  PreToolUse guard that carries confinement and coverage.
                  root.ts resolves a model-supplied path against the repository
                  and refuses anything that lands outside it.
dist/                 built output — the published artifact, `bun run build`
test/
  agent.test.ts       tools, config, sessions, retention, credential isolation
  workspace.test.ts   mode selection, worktrees, reuse, submodules
  diff.test.ts        change classification, three-dot semantics, untracked work
  context.test.ts     repo profile, context assembly, budget and coverage
  findings.test.ts    anchoring, fingerprint stability, dedupe, output schema
  reviewer.test.ts    coverage accounting, and reading whatever the model sent
  memory.test.ts      adapters, wire format, tools, CLI
  memory-oss.test.ts  live Qdrant round-trip (skips without Docker)
```

nimbus does not implement tools any more — the SDK ships them, and `src/tools/index.ts`
decides which of them exist. Read-only is stated twice, because the halves fail
differently: `READ_ONLY_TOOLS` is what the reviewer may use, and `MUTATING_TOOLS` is
removed from the request entirely, so Claude never sees a write tool to attempt.

**The repository under review configures nothing.** This is the rule the config layering
is built around, and the Agent SDK is the first runtime that can break it by default:
`cwd` is someone else's branch, and default options load that directory's
`.claude/settings.json`, its CLAUDE.md, and its hooks — which are shell commands.
Measured: a `SessionStart` hook in a reviewed repository executes on the machine running
the review, before the model is called. `src/harness.ts` closes it with
`settingSources: []` and a custom system prompt, and the test suite pins both.

Sessions are appended to `~/.nimbus/sessions/*.jsonl` (one JSON entry per line) — never
into the repository under review. Disable per-run with `--no-session`.

## Development

```bash
bun test                        # 254 tests
bun run typecheck               # tsc --noEmit
bun run build                   # emit dist/, and make the CLI executable
bun --watch src/cli.ts "prompt"
docker compose up -d qdrant     # unlocks the 6 live round-trip tests
```

The Qdrant tests skip themselves when nothing is listening on :6333, so the suite is green
either way. They use a deterministic fake embedder and `infer: false`, so they never call a
model and never spend anything.

To rename the agent, update `name` and `bin` in `package.json`, then `bun unlink && bun link`.
